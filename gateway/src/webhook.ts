// Event delivery to the API: every event is written to the disk outbox first (data\outbox\<event_id>.json),
// then POSTed with an HMAC-SHA256 signature of "<timestamp>.<body>"; the file is deleted on a 2xx. Failures
// are retried with backoff (2, 5, 15, 60 s, then every 60 s, forever) in order per account: one lane per
// account, one request in
// flight per lane, so a later event of an account is never delivered before an earlier one. Event ids are
// time-sortable, so the outbox is replayed in creation order at start-up before any new event.
// Delivery is at-least-once: the API must deduplicate by X-Gateway-Event-Id.
import { createHmac } from 'node:crypto';
import { mkdirSync, promises as fsp } from 'node:fs';
import { basename, join } from 'node:path';
import type { Logger } from './log.js';
import { EVENT_TYPES, type EventType, type GatewayEvent } from './types.js';
import { errorMessage, nowSeconds, removeFile, ulid, writeFileAtomic } from './util.js';

export interface WebhookOptions {
  url: string;
  secret: string;
  outboxDir: string;
  backoffMs: number[];
  timeoutMs: number;
  log: Logger;
  fetchImpl?: typeof fetch;
}

interface Item {
  event: GatewayEvent;
  body: string;
  file: string;
  persisted: Promise<boolean>;
  attempts: number;
  lastError: string | null;
}

interface Lane {
  accountId: string;
  queue: Item[];
  busy: boolean;
  timer: NodeJS.Timeout | null;
  failures: number;
}

/** Responses that mean "this payload will never be accepted": dead-lettered after DEAD_AFTER_ATTEMPTS tries. */
export const PERMANENT_REJECTIONS = new Set([400, 413, 415, 422]);
export const DEAD_AFTER_ATTEMPTS = 5;
const SEEN_LIMIT = 20_000;

/**
 * `X-Gateway-Signature`: HMAC-SHA256 over `<X-Gateway-Timestamp>.<raw body>` with the webhook secret. The
 * timestamp is covered by the signature, so a captured request cannot be replayed with a fresh timestamp
 * (the API also rejects timestamps older than 10 minutes and remembers recent event ids across restarts).
 */
export function signBody(secret: string, body: string, timestamp: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(body, 'utf8').digest('hex');
}

export class WebhookDelivery {
  private readonly lanes = new Map<string, Lane>();
  private readonly seen = new Set<string>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly deadDir: string;
  private readonly fetchImpl: typeof fetch;
  private stopped = false;
  private delivered = 0;
  private dead = 0;

  constructor(private readonly opts: WebhookOptions) {
    this.deadDir = join(opts.outboxDir, 'dead');
    mkdirSync(this.deadDir, { recursive: true });
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** Load the outbox left by a previous run (oldest first) and start delivering it. */
  async start(): Promise<number> {
    try {
      this.dead = (await fsp.readdir(this.deadDir)).filter((n) => n.endsWith('.json')).length;
    } catch {
      this.dead = 0;
    }
    const names = (await fsp.readdir(this.opts.outboxDir)).filter((n) => n.endsWith('.json')).sort();
    let loaded = 0;
    for (const name of names) {
      const file = join(this.opts.outboxDir, name);
      try {
        const body = await fsp.readFile(file, 'utf8');
        const event = JSON.parse(body) as GatewayEvent;
        if (!event.event_id || !event.account_id || !EVENT_TYPES.includes(event.type)) throw new Error('not an event');
        if (this.enqueue(event, body, true)) loaded++;
      } catch (err) {
        this.opts.log.error({ err, file }, 'unreadable outbox file moved to outbox\\dead');
        await fsp.rename(file, join(this.deadDir, name)).catch(() => undefined);
        this.dead++;
      }
    }
    if (loaded) this.opts.log.info({ events: loaded }, 'replaying webhook outbox');
    return loaded;
  }

  /** Create, persist and queue an event. Returns immediately; delivery happens in the background. */
  emit(type: EventType, accountId: string, payload: Record<string, unknown>): GatewayEvent {
    const event: GatewayEvent = {
      event_id: ulid(),
      type,
      account_id: accountId,
      at: new Date().toISOString(),
      payload,
    };
    this.enqueue(event);
    return event;
  }

  /** Queue an event unless its id was already queued in this process (deduplication). */
  enqueue(event: GatewayEvent, body?: string, alreadyOnDisk = false): boolean {
    if (this.stopped || this.seen.has(event.event_id)) return false;
    this.remember(event.event_id);
    const text = body ?? JSON.stringify(event);
    const file = join(this.opts.outboxDir, `${event.event_id}.json`);
    const persisted = alreadyOnDisk
      ? Promise.resolve(true)
      : writeFileAtomic(file, text).then(
          () => true,
          (err: unknown) => {
            this.opts.log.error({ err, event_id: event.event_id }, 'could not write outbox file; delivering from memory');
            return false;
          },
        );
    const lane = this.lane(event.account_id);
    lane.queue.push({ event, body: text, file, persisted, attempts: 0, lastError: null });
    this.kick(lane);
    return true;
  }

  /** Retry every waiting lane now (e.g. when the API reports it is back) instead of waiting for the backoff. */
  flushNow(): number {
    let pending = 0;
    for (const lane of this.lanes.values()) {
      pending += lane.queue.length;
      if (lane.timer) {
        clearTimeout(lane.timer);
        lane.timer = null;
      }
      lane.failures = 0;
      this.kick(lane);
    }
    return pending;
  }

  stats(): { pending: number; dead: number; delivered: number; failing_accounts: string[] } {
    let pending = 0;
    const failing: string[] = [];
    for (const lane of this.lanes.values()) {
      pending += lane.queue.length;
      if (lane.failures > 0) failing.push(lane.accountId);
    }
    return { pending, dead: this.dead, delivered: this.delivered, failing_accounts: failing };
  }

  /** Stop delivering (events stay in the outbox for the next start). */
  async stop(timeoutMs = 3000): Promise<void> {
    this.stopped = true;
    for (const lane of this.lanes.values()) {
      if (lane.timer) clearTimeout(lane.timer);
      lane.timer = null;
    }
    const all = Promise.allSettled([...this.inflight]);
    await Promise.race([all, new Promise((r) => setTimeout(r, timeoutMs).unref())]);
    // make sure every queued event reached the disk before the process goes away
    const writes: Promise<boolean>[] = [];
    for (const lane of this.lanes.values()) for (const item of lane.queue) writes.push(item.persisted);
    await Promise.allSettled(writes);
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > SEEN_LIMIT) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
  }

  private lane(accountId: string): Lane {
    let lane = this.lanes.get(accountId);
    if (!lane) {
      lane = { accountId, queue: [], busy: false, timer: null, failures: 0 };
      this.lanes.set(accountId, lane);
    }
    return lane;
  }

  private kick(lane: Lane): void {
    if (lane.busy || lane.timer || this.stopped || lane.queue.length === 0) return;
    const p = this.run(lane).catch((err: unknown) => {
      this.opts.log.error({ err, account_id: lane.accountId }, 'webhook lane crashed');
    });
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private async run(lane: Lane): Promise<void> {
    lane.busy = true;
    try {
      while (!this.stopped && lane.queue.length > 0) {
        const item = lane.queue[0]!;
        await item.persisted;
        const result = await this.deliver(item);
        if (this.stopped) return;
        if (result === 'retry') {
          const schedule = this.opts.backoffMs;
          const wait = schedule[Math.min(lane.failures, schedule.length - 1)] ?? 60_000;
          lane.failures++;
          if (lane.failures === 1 || lane.failures % 10 === 0) {
            this.opts.log.warn(
              {
                account_id: lane.accountId,
                event_id: item.event.event_id,
                error: item.lastError,
                queued: lane.queue.length,
                retry_in_ms: wait,
                failures: lane.failures,
              },
              'webhook delivery failed; events kept in the outbox',
            );
          }
          lane.timer = setTimeout(() => {
            lane.timer = null;
            this.kick(lane);
          }, wait);
          lane.timer.unref();
          return;
        }
        lane.queue.shift();
        if (lane.failures > 0) {
          this.opts.log.info({ account_id: lane.accountId, after_failures: lane.failures }, 'webhook delivery recovered');
        }
        lane.failures = 0;
        if (result === 'ok') {
          this.delivered++;
          await removeFile(item.file).catch((err: unknown) => {
            this.opts.log.warn({ err, file: item.file }, 'delivered event file could not be removed (will be re-sent)');
          });
        } else {
          this.dead++;
          this.opts.log.error(
            { account_id: lane.accountId, event_id: item.event.event_id, type: item.event.type, error: item.lastError },
            'webhook payload rejected permanently; moved to outbox\\dead',
          );
          await fsp.rename(item.file, join(this.deadDir, basename(item.file))).catch(() => undefined);
        }
      }
    } finally {
      lane.busy = false;
    }
  }

  private async deliver(item: Item): Promise<'ok' | 'retry' | 'dead'> {
    item.attempts++;
    try {
      const timestamp = String(nowSeconds()); // of this attempt; signed together with the body
      const res = await this.fetchImpl(this.opts.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gateway-Event-Id': item.event.event_id,
          'X-Gateway-Event-Type': item.event.type,
          'X-Gateway-Timestamp': timestamp,
          'X-Gateway-Signature': signBody(this.opts.secret, item.body, timestamp),
        },
        body: item.body,
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      await res.arrayBuffer().catch(() => undefined);
      if (res.ok) return 'ok';
      item.lastError = `HTTP ${res.status}`;
      if (PERMANENT_REJECTIONS.has(res.status) && item.attempts >= DEAD_AFTER_ATTEMPTS) return 'dead';
      return 'retry';
    } catch (err) {
      item.lastError = errorMessage(err);
      return 'retry';
    }
  }
}
