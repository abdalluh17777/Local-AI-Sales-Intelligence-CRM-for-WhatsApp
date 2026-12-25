// Webhook delivery: disk outbox while the API is down, ordered flush, replay after restart, dedupe,
// dead-lettering of permanently rejected payloads, and the manual flush trigger.
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/log.js';
import type { GatewayEvent } from '../src/types.js';
import { DEAD_AFTER_ATTEMPTS, WebhookDelivery, signBody } from '../src/webhook.js';
import {
  SECRET,
  WebhookSink,
  connectedAccount,
  makeTempDir,
  removeTempDir,
  startGateway,
  verifySignature,
  waitFor,
} from './helpers.js';

const jsonFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];

describe('disk outbox', () => {
  it('keeps events in the outbox while the API is down and flushes them in order when it is back', async () => {
    const sink = new WebhookSink();
    await sink.start();
    const t = await startGateway(sink.url, { env: { WEBHOOK_BACKOFF_MS: '100,150,200' } });
    try {
      const id = await connectedAccount(t, sink);
      const outbox = t.gw.config.outboxDir;
      await waitFor(() => jsonFiles(outbox).length === 0);
      await sink.stop();

      const res = await t.api('POST', `/accounts/${id}/send`, { jid: '966509990005@s.whatsapp.net', text: 'hello' });
      expect(res.status).toBe(200);
      const files = await waitFor(() => {
        const f = jsonFiles(outbox);
        return f.length >= 3 ? f : undefined;
      });
      expect(files).toEqual([...files].sort());
      const health = await t.api('GET', '/health', undefined, null);
      expect(health.body.outbox.pending).toBeGreaterThanOrEqual(3);
      expect(health.body.outbox.failing_accounts).toContain(id);

      const before = sink.events.length;
      await sink.start(); // same port
      await waitFor(() => jsonFiles(outbox).length === 0, 8000);
      const flushed = sink.events.slice(before).map((r) => r.event);
      const statuses = flushed
        .filter((e) => e.type === 'message.status' && e.payload.wa_message_id === res.body.wa_message_id)
        .map((e) => e.payload.status);
      expect(statuses).toEqual(['sent', 'delivered', 'read']);
      const ids = flushed.filter((e) => e.account_id === id).map((e) => e.event_id);
      expect(ids).toEqual([...ids].sort());
      expect(sink.events.slice(before).every((r) => r.signatureValid)).toBe(true);
    } finally {
      await t.close();
      await sink.stop();
      removeTempDir(t.dir);
    }
  });

  it('replays the outbox after a restart before any new event, and reconnects the account', async () => {
    const sink = new WebhookSink();
    await sink.start();
    const first = await startGateway(sink.url);
    const dir = first.dir;
    let second: Awaited<ReturnType<typeof startGateway>> | undefined;
    try {
      const id = await connectedAccount(first, sink);
      await sink.stop();
      const res = await first.api('POST', `/accounts/${id}/send`, { jid: '966501230005@s.whatsapp.net', text: 'x' });
      await waitFor(() => jsonFiles(first.gw.config.outboxDir).length >= 3);
      await first.close();
      const pending = jsonFiles(first.gw.config.outboxDir);
      expect(pending.length).toBeGreaterThanOrEqual(3);

      const before = sink.events.length;
      await sink.start();
      second = await startGateway(sink.url, { dir });
      const accounts = await second.api('GET', '/accounts');
      expect(accounts.body.map((a: { id: string }) => a.id)).toContain(id);
      await waitFor(() => jsonFiles(second!.gw.config.outboxDir).length === 0, 8000);
      const reconnected = await waitFor(() =>
        sink.events.slice(before).find((r) => r.event.type === 'connection.update' && r.event.payload.state === 'connected'),
      );
      const replayed = sink.events.slice(before).map((r) => r.event);
      const statusIdx = replayed.findIndex((e) => e.type === 'message.status' && e.payload.wa_message_id === res.body.wa_message_id);
      expect(statusIdx).toBeGreaterThanOrEqual(0);
      expect(statusIdx).toBeLessThan(replayed.indexOf(reconnected.event));
      expect(replayed.filter((e) => e.payload.wa_message_id === res.body.wa_message_id).map((e) => e.payload.status)).toEqual([
        'sent',
        'delivered',
        'read',
      ]);
    } finally {
      await second?.close();
      await first.close();
      await sink.stop();
      removeTempDir(dir);
    }
  });

  it('POST /outbox/flush retries immediately instead of waiting for the backoff', async () => {
    const sink = new WebhookSink();
    await sink.start();
    const t = await startGateway(sink.url, { env: { WEBHOOK_BACKOFF_MS: '60000' } });
    try {
      const id = await connectedAccount(t, sink);
      await sink.stop();
      await t.api('POST', `/accounts/${id}/fake/inbound`, { jid: '966500000003@s.whatsapp.net', text: 'نعم' });
      await waitFor(() => jsonFiles(t.gw.config.outboxDir).length === 1);
      await new Promise((r) => setTimeout(r, 100));
      await sink.start();
      const flush = await t.api('POST', '/outbox/flush');
      expect(flush.status).toBe(202);
      expect(flush.body.pending).toBe(1);
      await waitFor(() => sink.ofType('message.received', id).length === 1, 2000);
    } finally {
      await t.close();
      await sink.stop();
      removeTempDir(t.dir);
    }
  });
});

describe('WebhookDelivery unit', () => {
  const log = createLogger('silent');

  function event(id: string, accountId = 'acc1'): GatewayEvent {
    return { event_id: id, type: 'message.status', account_id: accountId, at: new Date().toISOString(), payload: { n: id } };
  }

  it('deduplicates events by event_id', async () => {
    const dir = makeTempDir();
    const bodies: string[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const wh = new WebhookDelivery({ url: 'http://127.0.0.1:1/x', secret: SECRET, outboxDir: dir, backoffMs: [10], timeoutMs: 1000, log, fetchImpl });
    try {
      await wh.start();
      expect(wh.enqueue(event('01AAAAAAAAAAAAAAAAAAAAAAAA'))).toBe(true);
      expect(wh.enqueue(event('01AAAAAAAAAAAAAAAAAAAAAAAA'))).toBe(false);
      wh.enqueue(event('01AAAAAAAAAAAAAAAAAAAAAAAB'));
      await waitFor(() => bodies.length === 2);
      await new Promise((r) => setTimeout(r, 50));
      expect(bodies).toHaveLength(2);
      expect(JSON.parse(bodies[0]!).event_id).toBe('01AAAAAAAAAAAAAAAAAAAAAAAA');
      await waitFor(() => jsonFiles(dir).length === 0);
    } finally {
      await wh.stop();
      removeTempDir(dir);
    }
  });

  it('signs "<timestamp>.<body>" with HMAC-SHA256 (sha256=<hex>)', () => {
    const body = JSON.stringify({ a: 'نص عربي' });
    const sig = signBody(SECRET, body, '1791045453');
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(sig).toBe('sha256=' + createHmac('sha256', SECRET).update(`1791045453.${body}`, 'utf8').digest('hex'));
    expect(verifySignature(SECRET, body, sig, '1791045453')).toBe(true);
    expect(verifySignature('other-secret', body, sig, '1791045453')).toBe(false);
    // the timestamp is signed: the same body with a fresh timestamp does not verify (no replay)
    expect(verifySignature(SECRET, body, sig, '1791049999')).toBe(false);
  });

  it('sends the signed timestamp in X-Gateway-Timestamp', async () => {
    const dir = makeTempDir();
    const seen: { ts: string; sig: string; body: string }[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push({ ts: headers['X-Gateway-Timestamp']!, sig: headers['X-Gateway-Signature']!, body: String(init?.body) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const wh = new WebhookDelivery({ url: 'http://127.0.0.1:1/x', secret: SECRET, outboxDir: dir, backoffMs: [10], timeoutMs: 1000, log, fetchImpl });
    try {
      await wh.start();
      wh.enqueue(event('01AAAAAAAAAAAAAAAAAAAAAAAC'));
      await waitFor(() => seen.length === 1);
      const { ts, sig, body } = seen[0]!;
      expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(5);
      expect(verifySignature(SECRET, body, sig, ts)).toBe(true);
    } finally {
      await wh.stop();
      removeTempDir(dir);
    }
  });

  it('keeps per-account order while another account is failing', async () => {
    const dir = makeTempDir();
    const delivered: string[] = [];
    let failB = true;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const ev = JSON.parse(String(init?.body)) as GatewayEvent;
      if (ev.account_id === 'B' && failB) return new Response('down', { status: 503 });
      delivered.push(`${ev.account_id}:${ev.payload.n}`);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const wh = new WebhookDelivery({ url: 'http://x/', secret: SECRET, outboxDir: dir, backoffMs: [20, 40], timeoutMs: 1000, log, fetchImpl });
    try {
      await wh.start();
      wh.emit('message.status', 'B', { n: 1 });
      wh.emit('message.status', 'A', { n: 1 });
      wh.emit('message.status', 'B', { n: 2 });
      wh.emit('message.status', 'A', { n: 2 });
      await waitFor(() => delivered.filter((d) => d.startsWith('A')).length === 2);
      expect(delivered).toEqual(['A:1', 'A:2']);
      failB = false;
      await waitFor(() => delivered.length === 4, 3000);
      expect(delivered.slice(2)).toEqual(['B:1', 'B:2']);
    } finally {
      await wh.stop();
      removeTempDir(dir);
    }
  });

  it(`moves a payload rejected ${DEAD_AFTER_ATTEMPTS} times with 422 to outbox\\dead and continues`, async () => {
    const dir = makeTempDir();
    const delivered: unknown[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const ev = JSON.parse(String(init?.body)) as GatewayEvent;
      if (ev.payload.poison) return new Response('bad', { status: 422 });
      delivered.push(ev.payload);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const wh = new WebhookDelivery({ url: 'http://x/', secret: SECRET, outboxDir: dir, backoffMs: [5], timeoutMs: 1000, log, fetchImpl });
    try {
      await wh.start();
      wh.emit('message.received', 'A', { poison: true });
      wh.emit('message.received', 'A', { ok: 1 });
      await waitFor(() => delivered.length === 1, 3000);
      expect(jsonFiles(join(dir, 'dead'))).toHaveLength(1);
      expect(wh.stats().dead).toBe(1);
    } finally {
      await wh.stop();
      removeTempDir(dir);
    }
  });
});
