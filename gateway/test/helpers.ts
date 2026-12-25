// Test helpers: a webhook sink that verifies signatures, and a fake-mode gateway on a random port with its
// own data folder under gateway\.tmp-tests\.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway, type Gateway } from '../src/server.js';
import type { GatewayEvent } from '../src/types.js';
import { ulid } from '../src/util.js';

export const TOKEN = 'test-token-0123456789';
export const SECRET = 'test-webhook-secret-abcdef';
export const GATEWAY_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TMP_ROOT = join(GATEWAY_ROOT, '.tmp-tests');

export interface ReceivedEvent {
  event: GatewayEvent;
  headers: IncomingHttpHeaders;
  signatureValid: boolean;
  raw: string;
}

/** The API's check: HMAC-SHA256 over `<timestamp>.<raw body>` (the timestamp is part of what is signed). */
export function verifySignature(
  secret: string,
  raw: string,
  header: string | undefined,
  timestamp: string | undefined,
): boolean {
  if (!header?.startsWith('sha256=') || !timestamp) return false;
  const mac = createHmac('sha256', secret).update(`${timestamp}.`, 'utf8').update(raw, 'utf8').digest('hex');
  const expected = Buffer.from('sha256=' + mac);
  const got = Buffer.from(header);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** A local stand-in for the API's /internal/wa/events endpoint. */
export class WebhookSink {
  readonly events: ReceivedEvent[] = [];
  /** HTTP status to answer with (200 = accept). */
  status = 200;
  port = 0;
  private server: Server | null = null;

  constructor(private readonly secret: string = SECRET) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}/internal/wa/events`;
  }

  async start(): Promise<void> {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (this.status >= 200 && this.status < 300) {
          const signature = req.headers['x-gateway-signature'];
          const timestamp = req.headers['x-gateway-timestamp'];
          this.events.push({
            event: JSON.parse(raw) as GatewayEvent,
            headers: req.headers,
            signatureValid: verifySignature(
              this.secret,
              raw,
              typeof signature === 'string' ? signature : undefined,
              typeof timestamp === 'string' ? timestamp : undefined,
            ),
            raw,
          });
        }
        res.writeHead(this.status, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', () => resolve());
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  ofType(type: string, accountId?: string): GatewayEvent[] {
    return this.events
      .map((e) => e.event)
      .filter((e) => e.type === type && (accountId === undefined || e.account_id === accountId));
  }

  async waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
    return waitFor(fn, timeoutMs);
  }
}

export async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export function makeTempDir(): string {
  const dir = join(TMP_ROOT, ulid());
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

export interface TestGateway {
  gw: Gateway;
  base: string;
  dir: string;
  api: <T = any>(method: string, path: string, body?: unknown, token?: string | null) => Promise<{ status: number; body: T }>;
  close: () => Promise<void>;
}

export async function startGateway(sinkUrl: string, options: { dir?: string; env?: Record<string, string> } = {}): Promise<TestGateway> {
  const dir = options.dir ?? makeTempDir();
  const env: NodeJS.ProcessEnv = {
    FAKE_WA: '1',
    FAKE_FAST: '1',
    GATEWAY_PORT: '0',
    GATEWAY_DATA_DIR: join(dir, 'data'),
    GATEWAY_AUTH_DIR: join(dir, 'auth'),
    ATTACHMENTS_DIR: join(dir, 'attachments'),
    API_WEBHOOK_URL: sinkUrl,
    GATEWAY_TOKEN: TOKEN,
    WEBHOOK_SECRET: SECRET,
    LOG_LEVEL: 'silent',
    WEBHOOK_BACKOFF_MS: '50,100,200',
    ...options.env,
  };
  const gw = await createGateway({ env });
  const base = await gw.listen();
  const api: TestGateway['api'] = async (method, path, body, token = TOKEN) => {
    const headers: Record<string, string> = {};
    if (token) headers['x-gateway-token'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, {
      method,
      headers,
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { gw, base, dir, api, close: () => gw.close() };
}

/** Create an account, connect it (fake QR then connected) and wait until it is connected. */
export async function connectedAccount(t: TestGateway, sink: WebhookSink, label = 'Sales'): Promise<string> {
  const created = await t.api<{ id: string }>('POST', '/accounts', { label });
  const id = created.body.id;
  await t.api('POST', `/accounts/${id}/connect`, {});
  await sink.waitFor(() => sink.ofType('connection.update', id).find((e) => e.payload.state === 'connected'));
  return id;
}
