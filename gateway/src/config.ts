// Configuration from the environment (with defaults) and the shared secrets file data\secrets.json.
import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleepSync, writeFileAtomicSync } from './util.js';

export interface Secrets {
  session_secret: string;
  gateway_token: string;
  webhook_secret: string;
}

export interface Config {
  root: string;
  host: string;
  port: number;
  webhookUrl: string;
  fake: boolean;
  /** FAKE_FAST=1: every fake-driver delay divided by 20 (tests). */
  fakeFast: boolean;
  dataDir: string;
  authDir: string;
  mediaDir: string;
  outboxDir: string;
  attachmentsDir: string;
  logLevel: string;
  baileysLogLevel: string;
  token: string;
  webhookSecret: string;
  version: string;
  /** Installed @whiskeysockets/baileys version (reported by /health). */
  baileysVersion: string;
  /** Webhook retry schedule; the last value repeats forever. */
  webhookBackoffMs: number[];
  webhookTimeoutMs: number;
  /** Reconnect schedule after a dropped WhatsApp connection; the last value repeats. */
  reconnectBackoffMs: number[];
  checkChunkSize: number;
  /** Pause between onWhatsApp chunks (real driver only). */
  checkChunkPauseMs: number;
  maxInboundMediaBytes: number;
  maxOutboundMediaBytes: number;
  qrTtlMs: number;
  typingCapMs: number;
  bodyLimitBytes: number;
}

/** The project folder: two levels above src/ or dist/. */
export const DEFAULT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

function readVersion(relative: string): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function intFrom(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function listFrom(value: string | undefined, fallback: number[]): number[] {
  if (!value) return fallback;
  const list = value
    .split(',')
    .map((v) => Number.parseInt(v.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return list.length ? list : fallback;
}

const truthy = (v: string | undefined): boolean => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

/** Build the configuration. Secrets come from env overrides or data\secrets.json (created when missing). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const root = resolve(env.SALESAI_ROOT || DEFAULT_ROOT);
  const dataDir = resolve(overrides.dataDir ?? (env.GATEWAY_DATA_DIR || join(root, 'gateway', 'data')));
  const requestedHost = (env.GATEWAY_HOST || '127.0.0.1').trim();
  const host = LOOPBACK.has(requestedHost) ? requestedHost : '127.0.0.1';

  let token = overrides.token ?? env.GATEWAY_TOKEN ?? '';
  let webhookSecret = overrides.webhookSecret ?? env.WEBHOOK_SECRET ?? '';
  if (!token || !webhookSecret) {
    const secrets = loadSecrets(join(root, 'data', 'secrets.json'));
    token ||= secrets.gateway_token;
    webhookSecret ||= secrets.webhook_secret;
  }

  const config: Config = {
    root,
    host,
    port: intFrom(env.GATEWAY_PORT ?? env.SALESAI_GATEWAY_PORT, 8821),
    webhookUrl: env.API_WEBHOOK_URL || 'http://127.0.0.1:8820/internal/wa/events',
    fake: truthy(env.FAKE_WA),
    fakeFast: truthy(env.FAKE_FAST),
    dataDir,
    authDir: resolve(env.GATEWAY_AUTH_DIR || join(root, 'gateway', 'auth')),
    mediaDir: join(dataDir, 'media'),
    outboxDir: join(dataDir, 'outbox'),
    attachmentsDir: resolve(env.ATTACHMENTS_DIR || join(root, 'data', 'attachments')),
    logLevel: env.LOG_LEVEL || 'info',
    baileysLogLevel: env.BAILEYS_LOG_LEVEL || 'warn',
    token,
    webhookSecret,
    version: readVersion('../package.json'),
    baileysVersion: readVersion('../node_modules/@whiskeysockets/baileys/package.json'),
    webhookBackoffMs: listFrom(env.WEBHOOK_BACKOFF_MS, [2000, 5000, 15000, 60000]),
    webhookTimeoutMs: intFrom(env.WEBHOOK_TIMEOUT_MS, 10000),
    reconnectBackoffMs: listFrom(env.RECONNECT_BACKOFF_MS, [2000, 5000, 10000, 30000, 60000]),
    checkChunkSize: 20,
    checkChunkPauseMs: intFrom(env.CHECK_CHUNK_PAUSE_MS, 1000),
    maxInboundMediaBytes: 25 * 1024 * 1024,
    maxOutboundMediaBytes: 100 * 1024 * 1024,
    qrTtlMs: 60_000,
    typingCapMs: 20_000,
    bodyLimitBytes: 1024 * 1024,
    ...overrides,
  };
  // derived paths follow an overridden data dir unless they were overridden themselves
  config.mediaDir = overrides.mediaDir ?? join(config.dataDir, 'media');
  config.outboxDir = overrides.outboxDir ?? join(config.dataDir, 'outbox');
  if (!LOOPBACK.has(config.host)) config.host = '127.0.0.1';
  if (!config.token || !config.webhookSecret) throw new Error('gateway token and webhook secret must not be empty');
  return config;
}

const SECRET_KEYS = ['session_secret', 'gateway_token', 'webhook_secret'] as const;
const newSecret = (): string => randomBytes(32).toString('base64url');

function parseJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('secrets file is not a JSON object');
  return parsed as Record<string, unknown>;
}

function pickSecrets(obj: Record<string, unknown>): Partial<Secrets> {
  const out: Partial<Secrets> = {};
  for (const k of SECRET_KEYS) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) out[k] = v;
  }
  return out;
}

const complete = (s: Partial<Secrets>): s is Secrets => SECRET_KEYS.every((k) => typeof s[k] === 'string');

/**
 * Read data\secrets.json; create it atomically when missing. The Python API uses the same file and schema and
 * may create it first: creation publishes a fully written temp file with an exclusive hard link (EEXIST means
 * the other process won, so its file is re-read). A file that is briefly empty or half-written (another
 * writer) is re-read for up to ~2 s. Missing keys are added (atomic replace); existing keys are never changed.
 */
export function loadSecrets(file: string): Secrets {
  mkdirSync(dirname(file), { recursive: true });
  let lastError: unknown;
  for (let attempt = 0; attempt < 40; attempt++) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      const fresh: Secrets = { session_secret: newSecret(), gateway_token: newSecret(), webhook_secret: newSecret() };
      if (createExclusive(file, JSON.stringify(fresh, null, 2) + '\n')) return fresh;
      continue; // somebody else created it in between: read theirs
    }
    try {
      const obj = parseJsonObject(raw);
      const found = pickSecrets(obj);
      if (complete(found)) return found;
      if (attempt < 5) {
        // possibly mid-write by the other process; give it a moment before filling in keys
        lastError = new Error('secrets file incomplete');
        sleepSync(50);
        continue;
      }
      const filled: Secrets = {
        session_secret: found.session_secret ?? newSecret(),
        gateway_token: found.gateway_token ?? newSecret(),
        webhook_secret: found.webhook_secret ?? newSecret(),
      };
      writeFileAtomicSync(file, JSON.stringify({ ...obj, ...filled }, null, 2) + '\n');
      return filled;
    } catch (err) {
      lastError = err; // empty or half-written file: retry
      sleepSync(50);
    }
  }
  throw new Error(`cannot read ${file}: ${String(lastError)}`);
}

/** Exclusive, atomic create: returns false when the file already exists. */
function createExclusive(file: string, content: string): boolean {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' });
  try {
    linkSync(tmp, file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    // file systems without hard links: fall back to an exclusive create of the final file
    try {
      writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' });
      return true;
    } catch (err2) {
      if ((err2 as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err2;
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

/** Directories outbound media may be read from. */
export function mediaRoots(config: Config): string[] {
  return [config.attachmentsDir, config.mediaDir];
}
