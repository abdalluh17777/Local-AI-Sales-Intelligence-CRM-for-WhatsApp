// AI Sales CRM WhatsApp gateway: Fastify HTTP API on 127.0.0.1 (token-protected except /health), one WhatsApp
// driver (Baileys, or the fake driver when FAKE_WA=1), and signed webhook delivery to the CRM API.
// No business logic lives here: no templates, scheduling, CRM lookups or sending policy.
import { timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccountRegistry } from './accounts.js';
import { DEFAULT_ROOT, loadConfig, mediaRoots, type Config } from './config.js';
import type { DriverHost, WaDriver } from './driver.js';
import { FakeDriver } from './fake.js';
import { createLogger, type Logger } from './log.js';
import { resolveOutboundMedia } from './media.js';
import { GatewayError, notConnected, type CheckResult, type ConnectionChange, type SendRequest } from './types.js';
import { errorMessage, sleep } from './util.js';
import { WebhookDelivery } from './webhook.js';

// ---------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------

/** Personal-chat JID ("<digits>@s.whatsapp.net", "<digits>@lid") or an E.164 number; groups are refused. */
export function normalizeChatJid(input: string): string | null {
  const s = input.trim();
  let m = /^\+?(\d{6,20})(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/.exec(s);
  if (m) return `${m[1]}@s.whatsapp.net`;
  m = /^(\d{6,20})(?::\d+)?@lid$/.exec(s);
  if (m) return `${m[1]}@lid`;
  m = /^\+?([1-9]\d{6,14})$/.exec(s.replace(/[\s()-]/g, ''));
  if (m) return `${m[1]}@s.whatsapp.net`;
  return null;
}

const PHONE_RE = /^\+?[1-9]\d{6,14}$/;
const cleanPhone = (v: string): string => v.trim().replace(/[\s()-]/g, '');

const jidField = z
  .string()
  .max(120)
  .transform((v, ctx) => {
    const jid = normalizeChatJid(v);
    if (!jid) {
      ctx.addIssue({ code: 'custom', message: 'must be <digits>@s.whatsapp.net, <digits>@lid or an E.164 number' });
      return z.NEVER;
    }
    return jid;
  });

const phoneField = z
  .string()
  .max(32)
  .transform(cleanPhone)
  .refine((v) => PHONE_RE.test(v), { message: 'must be an E.164 phone number' });

const CreateAccountBody = z.object({
  label: z.string().trim().min(1).max(100),
  id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}$/)
    .optional(),
});

const ConnectBody = z.object({
  method: z.enum(['qr', 'pairing']).default('qr'),
  phone: phoneField.optional(),
});

const PairBody = z.object({ phone: phoneField });

const CheckBody = z.object({ phones: z.array(z.string().max(64)).min(1).max(500) });

const PresenceBody = z.object({
  jid: jidField,
  state: z.enum(['composing', 'paused', 'available', 'unavailable']),
});

const SendBody = z
  .object({
    jid: jidField,
    text: z.string().min(1).max(65_536).optional(),
    media: z
      .object({
        path: z.string().min(3).max(1024),
        mime: z
          .string()
          .max(200)
          .regex(/^[\w.+-]+\/[\w.+-]+/, 'must be a MIME type'),
        caption: z.string().max(4096).optional(),
        file_name: z.string().min(1).max(255).optional(),
      })
      .optional(),
    quoted: z
      .object({
        wa_message_id: z.string().min(1).max(128),
        from_me: z.boolean().optional(),
        text: z.string().max(4096).optional(),
      })
      .optional(),
    typing_ms: z.number().int().min(0).max(600_000).optional(),
  })
  .refine((b) => b.text !== undefined || b.media !== undefined, { message: 'text or media is required' });

const ReadBody = z.object({
  jid: jidField,
  wa_message_ids: z.array(z.string().min(1).max(128)).min(1).max(200),
});

const FakeInboundBody = z.object({
  jid: jidField,
  text: z.string().min(1).max(65_536),
  push_name: z.string().max(100).optional(),
  quoted_wa_message_id: z.string().max(128).optional(),
});

function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const message = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    throw new GatewayError(400, 'invalid_request', message);
  }
  return result.data;
}

// ---------------------------------------------------------------------------------------------------------
// Gateway
// ---------------------------------------------------------------------------------------------------------

export interface GatewayOptions {
  env?: NodeJS.ProcessEnv;
  config?: Partial<Config>;
  logger?: Logger;
  driverFactory?: (host: DriverHost) => WaDriver | Promise<WaDriver>;
  fetchImpl?: typeof fetch;
}

export interface Gateway {
  app: FastifyInstance;
  config: Config;
  registry: AccountRegistry;
  driver: WaDriver;
  webhook: WebhookDelivery;
  log: Logger;
  /** Listen on config.host:config.port, then reconnect accounts that were connected. Returns the base URL. */
  listen(): Promise<string>;
  /** Close sockets, timers and the HTTP server (no events are emitted). */
  close(): Promise<void>;
}

type IdParams = { Params: { id: string } };

export async function createGateway(options: GatewayOptions = {}): Promise<Gateway> {
  const config = loadConfig(options.env ?? process.env, options.config);
  const log = options.logger ?? createLogger(config.logLevel);
  for (const dir of [config.dataDir, config.authDir, config.mediaDir, config.outboxDir]) mkdirSync(dir, { recursive: true });
  const startedAt = Date.now();

  const registry = new AccountRegistry(join(config.dataDir, 'accounts.json'), log, config.qrTtlMs).load();
  const webhook = new WebhookDelivery({
    url: config.webhookUrl,
    secret: config.webhookSecret,
    outboxDir: config.outboxDir,
    backoffMs: config.webhookBackoffMs,
    timeoutMs: config.webhookTimeoutMs,
    log: log.child({ module: 'webhook' }),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  await webhook.start(); // replay the outbox before any new event

  const host: DriverHost = {
    config,
    log,
    connection(accountId: string, change: ConnectionChange) {
      const account = registry.applyConnection(accountId, change);
      if (!account) return;
      const payload: Record<string, unknown> = { account_id: accountId, state: change.state };
      if (change.qr) {
        payload.qr = change.qr;
        payload.qr_expires_at = account.qr_expires_at ? new Date(account.qr_expires_at).toISOString() : null;
      }
      if (change.pairing_code) payload.pairing_code = change.pairing_code;
      if (change.reason !== undefined) payload.reason = change.reason;
      if (change.status_code !== undefined) payload.status_code = change.status_code;
      if (change.retry_in_s !== undefined) payload.retry_in_s = change.retry_in_s;
      if (change.state === 'connected') {
        payload.phone = account.phone;
        payload.name = account.name;
        payload.platform = account.platform;
      }
      log.info({ account_id: accountId, state: change.state, reason: change.reason }, 'account state');
      webhook.emit('connection.update', accountId, payload);
    },
    emit(type, accountId, payload) {
      if (!registry.get(accountId)) return;
      webhook.emit(type, accountId, { account_id: accountId, ...payload });
    },
    accountIndex: (accountId: string) => registry.index(accountId),
  };

  let driver: WaDriver;
  if (options.driverFactory) driver = await options.driverFactory(host);
  else if (config.fake) driver = new FakeDriver(host);
  else {
    const { BaileysDriver } = await import('./wa.js'); // Baileys is only loaded for the real driver
    driver = new BaileysDriver(host);
  }

  const app = Fastify({
    loggerInstance: log.child({ module: 'http' }) as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: config.bodyLimitBytes,
    return503OnClosing: true,
  });

  // JSON parser that accepts an empty body as {} (POST /connect, /logout, /disconnect without a body)
  app.removeContentTypeParser(['application/json', 'text/plain']);
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new GatewayError(400, 'invalid_json', 'request body is not valid JSON'), undefined);
    }
  });
  // any other content type: an empty body is fine (clients that always send one), anything else is refused
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, {});
    done(new GatewayError(415, 'unsupported_media_type', 'send JSON with Content-Type: application/json'), undefined);
  });

  const tokenHash = createHash('sha256').update(config.token).digest();
  const tokenMatches = (provided: string): boolean =>
    timingSafeEqual(createHash('sha256').update(provided).digest(), tokenHash);

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split('?')[0];
    if (path === '/health') return;
    const provided = request.headers['x-gateway-token'];
    if (typeof provided !== 'string' || !tokenMatches(provided)) {
      log.warn({ method: request.method, path, ip: request.ip }, 'rejected request without a valid gateway token');
      await reply.code(401).send({ error: { code: 'unauthorized', message: 'missing or wrong X-Gateway-Token' } });
      return reply;
    }
  });

  app.addHook('onResponse', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (path === '/health') return;
    const entry = { method: request.method, path, status: reply.statusCode, ms: Math.round(reply.elapsedTime) };
    if (reply.statusCode >= 500) log.warn(entry, 'request failed');
    else log.debug(entry, 'request');
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof GatewayError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    }
    const err = error as { code?: string; statusCode?: number; message?: string };
    if (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({ error: { code: 'payload_too_large', message: 'request body exceeds 1 MB' } });
    }
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: 'bad_request', message: err.message ?? 'bad request' } });
    }
    log.error({ err: error, method: request.method, path: request.url.split('?')[0] }, 'unhandled request error');
    return reply.code(500).send({ error: { code: 'internal', message: errorMessage(error) } });
  });

  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send({ error: { code: 'not_found', message: `no route ${request.method} ${request.url.split('?')[0]}` } });
  });

  // ---- routes -------------------------------------------------------------------------------------------

  app.get('/health', async () => ({
    ok: true,
    fake: config.fake,
    driver: driver.kind,
    uptime_s: Math.round((Date.now() - startedAt) / 1000),
    version: config.version,
    baileys_version: config.baileysVersion,
    accounts: registry.list().map(AccountRegistry.view),
    outbox: webhook.stats(),
  }));

  app.get('/accounts', async () => registry.list().map(AccountRegistry.view));

  app.post('/accounts', async (request, reply) => {
    const body = parse(CreateAccountBody, request.body);
    const account = registry.create(body.label, body.id);
    log.info({ account_id: account.id }, 'account created');
    return reply.code(201).send(AccountRegistry.view(account));
  });

  app.get<IdParams>('/accounts/:id', async (request) => {
    const a = registry.require(request.params.id);
    return { ...AccountRegistry.view(a), ...AccountRegistry.statusView(a) };
  });

  app.delete<IdParams>('/accounts/:id', async (request, reply) => {
    const { id } = request.params;
    const a = registry.require(id);
    if (driver.isActive(id) || a.status === 'connected') {
      throw new GatewayError(409, 'account_busy', 'disconnect or log out the account before deleting it');
    }
    await driver.forget(id);
    registry.remove(id);
    log.info({ account_id: id }, 'account deleted');
    return reply.code(204).send();
  });

  app.post<IdParams>('/accounts/:id/connect', async (request) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(ConnectBody, request.body);
    await driver.connect(id, { method: body.method, ...(body.phone ? { phone: body.phone } : {}) });
    if (body.method === 'pairing' && body.phone) {
      const code = await driver.pair(id, body.phone);
      return { status: registry.require(id).status, pairing_code: code };
    }
    return { status: registry.require(id).status };
  });

  app.get<IdParams>('/accounts/:id/qr', async (request) => registry.currentQr(request.params.id));

  app.post<IdParams>('/accounts/:id/pair', async (request) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(PairBody, request.body);
    return { code: await driver.pair(id, body.phone) };
  });

  app.post<IdParams>('/accounts/:id/logout', async (request) => {
    const { id } = request.params;
    registry.require(id);
    await driver.logout(id);
    registry.patch(id, { status: 'disconnected', auto_connect: false });
    return { status: registry.require(id).status };
  });

  app.post<IdParams>('/accounts/:id/disconnect', async (request) => {
    const { id } = request.params;
    registry.require(id);
    await driver.disconnect(id);
    registry.patch(id, { status: 'disconnected', auto_connect: false, qr: null, qr_expires_at: null });
    return { status: registry.require(id).status };
  });

  app.get<IdParams>('/accounts/:id/status', async (request) => AccountRegistry.statusView(registry.require(request.params.id)));

  app.post<IdParams>('/accounts/:id/check', async (request) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(CheckBody, request.body);
    if (!driver.isOpen(id)) throw notConnected(id);
    const results: (CheckResult | null)[] = body.phones.map((phone) =>
      PHONE_RE.test(cleanPhone(phone)) ? null : { phone, exists: null, jid: null, error: 'invalid_phone' },
    );
    const valid = body.phones.filter((_, i) => results[i] === null);
    const checked = valid.length ? await driver.check(id, valid) : [];
    let next = 0;
    return results.map((r) => r ?? checked[next++] ?? { phone: '', exists: null, jid: null, error: 'check_failed' });
  });

  app.get<{ Params: { id: string; jid: string } }>('/accounts/:id/profile/:jid', async (request) => {
    const { id } = request.params;
    registry.require(id);
    const jid = normalizeChatJid(decodeURIComponent(request.params.jid));
    if (!jid) throw new GatewayError(400, 'invalid_request', 'jid must be a personal chat JID');
    if (!driver.isOpen(id)) throw notConnected(id);
    return driver.profile(id, jid);
  });

  app.post<IdParams>('/accounts/:id/presence', async (request, reply) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(PresenceBody, request.body);
    if (!driver.isOpen(id)) throw notConnected(id);
    await driver.presence(id, body.jid, body.state);
    return reply.code(204).send();
  });

  app.post<IdParams>('/accounts/:id/send', async (request) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(SendBody, request.body);
    const sendRequest: SendRequest = { jid: body.jid };
    if (body.text !== undefined) sendRequest.text = body.text;
    if (body.quoted) sendRequest.quoted = body.quoted;
    if (body.media) {
      const path = await resolveOutboundMedia(body.media.path, mediaRoots(config), config.maxOutboundMediaBytes);
      sendRequest.media = { ...body.media, path };
    }
    if (!driver.isOpen(id)) throw notConnected(id);
    const typing = Math.min(body.typing_ms ?? 0, config.typingCapMs);
    if (typing > 0) {
      await driver.presence(id, body.jid, 'composing').catch((err: unknown) =>
        log.warn({ account_id: id, error: errorMessage(err) }, 'typing presence failed'),
      );
      await sleep(typing);
      if (request.raw.socket?.destroyed) {
        // the API gave up waiting: do not send behind its back (it will decide whether to retry)
        log.warn({ account_id: id }, 'client disconnected during the typing delay; message not sent');
        throw new GatewayError(499, 'client_closed', 'client disconnected before the message was sent');
      }
      if (!driver.isOpen(id)) throw notConnected(id);
      await driver.presence(id, body.jid, 'paused').catch((err: unknown) =>
        log.warn({ account_id: id, error: errorMessage(err) }, 'paused presence failed'),
      );
    }
    const result = await driver.send(id, sendRequest);
    log.info({ account_id: id, wa_message_id: result.wa_message_id, media: Boolean(sendRequest.media) }, 'message sent');
    return result;
  });

  app.post<IdParams>('/accounts/:id/read', async (request, reply) => {
    const { id } = request.params;
    registry.require(id);
    const body = parse(ReadBody, request.body);
    if (!driver.isOpen(id)) throw notConnected(id);
    await driver.read(id, body.jid, body.wa_message_ids);
    return reply.code(204).send();
  });

  app.post('/outbox/flush', async (_request, reply) => reply.code(202).send({ pending: webhook.flushNow() }));

  if (driver.injectInbound) {
    const inject = driver.injectInbound.bind(driver);
    app.post<IdParams>('/accounts/:id/fake/inbound', async (request) => {
      const { id } = request.params;
      registry.require(id);
      const body = parse(FakeInboundBody, request.body);
      return inject(id, {
        jid: body.jid,
        text: body.text,
        ...(body.push_name ? { push_name: body.push_name } : {}),
        ...(body.quoted_wa_message_id ? { quoted_wa_message_id: body.quoted_wa_message_id } : {}),
      });
    });
  }

  let closed = false;
  const gateway: Gateway = {
    app,
    config,
    registry,
    driver,
    webhook,
    log,
    async listen() {
      const address = await app.listen({ host: config.host, port: config.port });
      for (const account of registry.list()) {
        if (!account.auto_connect) continue;
        if (!(await driver.hasSession(account.id))) {
          registry.patch(account.id, { auto_connect: false });
          continue;
        }
        log.info({ account_id: account.id }, 'reconnecting account from the previous run');
        driver.connect(account.id, { method: 'qr' }).catch((err: unknown) => {
          log.error({ err, account_id: account.id }, 'auto-connect failed');
        });
      }
      return address;
    },
    async close() {
      if (closed) return;
      closed = true;
      await driver.shutdown().catch((err: unknown) => log.error({ err }, 'driver shutdown failed'));
      await app.close().catch((err: unknown) => log.error({ err }, 'http close failed'));
      await webhook.stop();
    },
  };
  return gateway;
}

// ---------------------------------------------------------------------------------------------------------
// Entry point (node dist/server.js, tsx watch src/server.ts)
// ---------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  // Keep temp files (Baileys media encryption, Node caches) inside the project even when started without env.ps1
  const root = resolve(process.env.SALESAI_ROOT || DEFAULT_ROOT);
  const temp = process.env.TEMP ?? '';
  if (!resolve(temp || '.').toLowerCase().startsWith(root.toLowerCase())) {
    const tmp = join(root, 'cache', 'tmp');
    mkdirSync(tmp, { recursive: true });
    process.env.TEMP = tmp;
    process.env.TMP = tmp;
  }

  let gateway: Gateway;
  try {
    gateway = await createGateway();
  } catch (err) {
    process.stderr.write(`gateway failed to start: ${errorMessage(err)}\n`);
    process.exit(1);
  }
  const { log, config } = gateway;
  process.on('unhandledRejection', (reason) => log.error({ err: reason }, 'unhandled promise rejection'));
  // An uncaught exception leaves the WhatsApp driver in an unknown state: log it and exit non-zero so the
  // supervisor (scripts\supervise.ps1) restarts the gateway. Nothing is lost: every event is already in the
  // disk outbox and is replayed at the next start, and sessions reconnect from gateway\auth.
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'uncaught exception: exiting with code 1 (the supervisor restarts the gateway)');
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 3000).unref();
    gateway.close().then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });

  try {
    const url = await gateway.listen();
    log.info(
      { url, fake: config.fake, driver: gateway.driver.kind, webhook: config.webhookUrl, data_dir: config.dataDir, version: config.version },
      'gateway listening',
    );
  } catch (err) {
    log.fatal({ err }, 'could not listen');
    await gateway.close().catch(() => undefined);
    process.exit(1);
  }

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    gateway.close().then(
      () => process.exit(0),
      (err: unknown) => {
        log.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => stop(signal));
}

const entry = process.argv[1] ? resolve(process.argv[1]).toLowerCase() : '';
const self = fileURLToPath(import.meta.url).toLowerCase();
if (entry && (entry === self || entry === self.replace(/\.js$/, '.ts') || entry === self.replace(/\.ts$/, '.js'))) {
  void main();
}
