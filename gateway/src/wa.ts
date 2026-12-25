// Real WhatsApp driver on Baileys (multi-device protocol). One socket per account, auth state in
// gateway\auth\<account>\ (useMultiFileAuthState), automatic reconnect with backoff, and translation of
// Baileys events into gateway events. The socket factory is injectable so tests can drive a mocked socket.
import { promises as fsp } from 'node:fs';
import { basename, join } from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isLidUser,
  isPnUser,
  jidDecode,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  toNumber,
  useMultiFileAuthState,
  type AnyMessageContent,
  type ConnectionState,
  type Contact,
  type MiscMessageGenerationOptions,
  type SocketConfig,
  type WACallEvent,
  type WAMessage,
  type WAMessageKey,
  type WAMessageUpdate,
  type WASocket,
  type WAVersion,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import type { ConnectOptions, DriverHost, WaDriver } from './driver.js';
import { MEDIA_KINDS, extensionFor, outboundKind, saveInboundMedia } from './media.js';
import {
  GatewayError,
  notConnected,
  type CheckResult,
  type ConnectMethod,
  type MediaKind,
  type MessageStatus,
  type PresenceState,
  type ProfileResult,
  type SendRequest,
  type SendResult,
} from './types.js';
import { digitsOf, errorMessage, nowSeconds, removeDir, sleep } from './util.js';

type ILogger = SocketConfig['logger'];
type LongLike = Parameters<typeof toNumber>[0];

// ---------------------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------------------------------------

const S = proto.WebMessageInfo.Status;

/** Baileys/WhatsApp message status -> gateway status (PENDING and unknown values -> null). */
export function mapStatus(status: number | null | undefined): MessageStatus | null {
  switch (status) {
    case S.SERVER_ACK:
      return 'sent';
    case S.DELIVERY_ACK:
      return 'delivered';
    case S.READ:
      return 'read';
    case S.PLAYED:
      return 'played';
    case S.ERROR:
      return 'failed';
    default:
      return null;
  }
}

/** "966500000001:12@s.whatsapp.net" -> "+966500000001". */
export function phoneFromUserId(id: string | null | undefined): string | null {
  if (!id) return null;
  const user = jidDecode(id)?.user ?? digitsOf(id);
  return user ? `+${user}` : null;
}

export function statusCodeOf(err: unknown): number | undefined {
  const e = err as { output?: { statusCode?: number }; statusCode?: number } | undefined;
  return e?.output?.statusCode ?? e?.statusCode;
}

export type CloseAction = 'logged_out' | 'stop' | 'restart' | 'reconnect';

/** Decide what to do when a socket closes. `paired` = the auth folder holds a completed pairing. */
export function classifyClose(code: number | undefined, paired: boolean): { action: CloseAction; reason: string } {
  switch (code) {
    case DisconnectReason.loggedOut:
      return { action: 'logged_out', reason: 'logged_out' };
    case DisconnectReason.multideviceMismatch:
      return { action: 'logged_out', reason: 'multidevice_mismatch' };
    case DisconnectReason.forbidden:
      return { action: 'stop', reason: 'forbidden' };
    case DisconnectReason.connectionReplaced:
      return { action: 'stop', reason: 'connection_replaced' };
    case DisconnectReason.restartRequired:
      return { action: 'restart', reason: 'restart_required' };
    default:
      break;
  }
  if (!paired) return { action: 'stop', reason: code === DisconnectReason.timedOut ? 'qr_timeout' : 'closed_before_pairing' };
  const names: Record<number, string> = {
    [DisconnectReason.connectionClosed]: 'connection_closed',
    [DisconnectReason.connectionLost]: 'connection_lost',
    [DisconnectReason.badSession]: 'bad_session',
    [DisconnectReason.unavailableService]: 'unavailable_service',
  };
  return { action: 'reconnect', reason: (code !== undefined && names[code]) || 'connection_error' };
}

export interface DescribedMedia {
  kind: MediaKind;
  mime: string;
  file_name?: string;
  seconds?: number;
  size?: number;
  ptt?: boolean;
}

export type DescribedMessage =
  | { kind: 'skip'; contentType?: string }
  | { kind: 'reaction'; contentType: 'reactionMessage'; target: string | null; emoji: string }
  | { kind: 'message'; contentType: string; text: string | null; media?: DescribedMedia; quoted?: string };

/** Message types that carry no user content (protocol, key distribution, edits, pins, polls votes...). */
const SKIP_TYPES = new Set([
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'keepInChatMessage',
  'pinInChatMessage',
  'encReactionMessage',
  'encEventResponseMessage',
  'deviceSentMessage',
]);

const DEFAULT_MIME: Record<MediaKind, string> = {
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/ogg',
  document: 'application/octet-stream',
  sticker: 'image/webp',
};

/** Classify a Baileys message and pull out text, media metadata and the quoted message id. */
export function describeMessage(msg: WAMessage): DescribedMessage {
  const content = normalizeMessageContent(msg.message);
  if (!content) return { kind: 'skip' };
  const type = getContentType(content);
  if (!type) return { kind: 'skip' };
  if (type === 'reactionMessage') {
    const r = content.reactionMessage;
    return { kind: 'reaction', contentType: 'reactionMessage', target: r?.key?.id ?? null, emoji: r?.text ?? '' };
  }
  if (SKIP_TYPES.has(type)) return { kind: 'skip', contentType: type };
  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.ptvMessage?.caption ||
    null;
  const inner = (content as Record<string, unknown>)[type] as
    | {
        contextInfo?: proto.IContextInfo | null;
        mimetype?: string | null;
        fileName?: string | null;
        seconds?: number | null;
        fileLength?: LongLike;
        ptt?: boolean | null;
      }
    | null
    | undefined;
  let media: DescribedMedia | undefined;
  const kind = MEDIA_KINDS[type];
  if (kind && inner) {
    media = { kind, mime: inner.mimetype || DEFAULT_MIME[kind] };
    if (inner.fileName) media.file_name = inner.fileName;
    if (typeof inner.seconds === 'number' && inner.seconds > 0) media.seconds = inner.seconds;
    if (inner.fileLength !== null && inner.fileLength !== undefined) media.size = toNumber(inner.fileLength);
    if (kind === 'audio') media.ptt = Boolean(inner.ptt);
  }
  const quoted = inner?.contextInfo?.stanzaId ?? undefined;
  return {
    kind: 'message',
    contentType: type,
    text,
    ...(media ? { media } : {}),
    ...(quoted ? { quoted } : {}),
  };
}

/** Chats the gateway ignores: groups, status broadcast, broadcast lists, newsletters. */
export function isIgnoredJid(jid: string | null | undefined): boolean {
  if (!jid) return true;
  return Boolean(isJidGroup(jid) || isJidStatusBroadcast(jid) || isJidBroadcast(jid) || isJidNewsletter(jid));
}

// ---------------------------------------------------------------------------------------------------------
// Socket factory
// ---------------------------------------------------------------------------------------------------------

export interface SocketBundle {
  sock: WASocket;
  saveCreds: () => Promise<void>;
  /** True once the auth state holds a completed pairing (creds.account is set by pair-success). */
  isPaired: () => boolean;
}

export interface SocketContext {
  accountId: string;
  authPath: string;
  logger: ILogger;
  getMessage: (key: WAMessageKey) => Promise<proto.IMessage | undefined>;
}

export type SocketFactory = (ctx: SocketContext) => Promise<SocketBundle>;

let versionCache: { version: WAVersion; at: number } | null = null;

/** Latest WhatsApp Web version (cached 6 h; falls back to Baileys' bundled version after 8 s or on error). */
async function waVersion(logger: ILogger): Promise<WAVersion | undefined> {
  if (versionCache && Date.now() - versionCache.at < 6 * 3600_000) return versionCache.version;
  try {
    const result = await Promise.race([
      fetchLatestBaileysVersion(),
      sleep(8000).then(() => {
        throw new Error('timeout');
      }),
    ]);
    if (result.isLatest || !versionCache) versionCache = { version: result.version, at: Date.now() };
    return result.version;
  } catch (err) {
    logger.warn({ err: errorMessage(err) }, 'could not fetch the latest WhatsApp Web version; using the bundled one');
    return versionCache?.version;
  }
}

export const defaultSocketFactory: SocketFactory = async (ctx) => {
  await fsp.mkdir(ctx.authPath, { recursive: true });
  let { state, saveCreds } = await useMultiFileAuthState(ctx.authPath);
  if (state.creds.me && !state.creds.account) {
    // an abandoned pairing-code attempt leaves an identity that cannot log in: start clean
    await removeDir(ctx.authPath);
    await fsp.mkdir(ctx.authPath, { recursive: true });
    ({ state, saveCreds } = await useMultiFileAuthState(ctx.authPath));
  }
  const version = await waVersion(ctx.logger);
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, ctx.logger) },
    browser: Browsers.windows('Chrome'),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    logger: ctx.logger,
    getMessage: ctx.getMessage,
    shouldIgnoreJid: (jid) => Boolean(isJidBroadcast(jid) || isJidNewsletter(jid)),
  });
  return { sock, saveCreds, isPaired: () => Boolean(state.creds.account) };
};

// ---------------------------------------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------------------------------------

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

interface Session {
  accountId: string;
  method: ConnectMethod;
  sock: WASocket | null;
  open: boolean;
  closing: boolean;
  wiped: boolean;
  generation: number;
  attempt: number;
  reconnectTimer: NodeJS.Timeout | null;
  qrReady: Deferred;
  paired: () => boolean;
  queue: Promise<void>;
}

interface ContactInfo {
  name?: string;
  notify?: string;
  verifiedName?: string;
}

const RECENT_LIMIT = 2000;
const STATUS_SEEN_LIMIT = 5000;
const CONTACTS_LIMIT = 20000;

function withTimeout<T>(promise: Promise<T>, ms: number, code = 'timeout'): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new GatewayError(504, code, `WhatsApp did not answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function boundedSet<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export interface BaileysDriverOptions {
  socketFactory?: SocketFactory;
}

export class BaileysDriver implements WaDriver {
  readonly kind = 'baileys' as const;
  private readonly sessions = new Map<string, Session>();
  private readonly recent = new Map<string, Map<string, WAMessage>>();
  private readonly contacts = new Map<string, Map<string, ContactInfo>>();
  private readonly statusSeen = new Map<string, Map<string, true>>();
  private readonly factory: SocketFactory;

  constructor(
    private readonly host: DriverHost,
    options: BaileysDriverOptions = {},
  ) {
    this.factory = options.socketFactory ?? defaultSocketFactory;
  }

  private get cfg() {
    return this.host.config;
  }

  private authPath(accountId: string): string {
    return join(this.cfg.authDir, accountId);
  }

  private cache<T>(store: Map<string, Map<string, T>>, accountId: string): Map<string, T> {
    let m = store.get(accountId);
    if (!m) {
      m = new Map();
      store.set(accountId, m);
    }
    return m;
  }

  private baileysLogger(accountId: string): ILogger {
    return this.host.log.child({ module: 'baileys', account_id: accountId }, { level: this.cfg.baileysLogLevel }) as unknown as ILogger;
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------

  async connect(accountId: string, options: ConnectOptions): Promise<void> {
    const existing = this.sessions.get(accountId);
    if (existing && !existing.closing) {
      if (options.method === 'pairing') existing.method = 'pairing';
      return;
    }
    const session: Session = {
      accountId,
      method: options.method,
      sock: null,
      open: false,
      closing: false,
      wiped: false,
      generation: 0,
      attempt: 0,
      reconnectTimer: null,
      qrReady: deferred(),
      paired: () => false,
      queue: Promise.resolve(),
    };
    this.sessions.set(accountId, session);
    this.host.connection(accountId, { state: 'connecting' });
    await this.start(session);
  }

  private async start(s: Session): Promise<void> {
    if (s.closing) return;
    const gen = ++s.generation;
    s.open = false;
    s.qrReady = deferred();
    const logger = this.baileysLogger(s.accountId);
    let bundle: SocketBundle;
    try {
      bundle = await this.factory({
        accountId: s.accountId,
        authPath: this.authPath(s.accountId),
        logger,
        getMessage: async (key) => (key.id ? this.cache(this.recent, s.accountId).get(key.id)?.message ?? undefined : undefined),
      });
    } catch (err) {
      this.host.log.error({ err, account_id: s.accountId }, 'could not start the WhatsApp socket');
      if (!s.closing && this.sessions.get(s.accountId) === s) this.scheduleReconnect(s, `start_failed: ${errorMessage(err)}`);
      return;
    }
    if (s.closing || gen !== s.generation || this.sessions.get(s.accountId) !== s) {
      await bundle.sock.end(undefined).catch(() => undefined);
      return;
    }
    s.sock = bundle.sock;
    s.paired = bundle.isPaired;
    this.wire(s, gen, bundle);
  }

  private wire(s: Session, gen: number, bundle: SocketBundle): void {
    const { sock } = bundle;
    const id = s.accountId;
    const current = (): boolean => !s.closing && s.generation === gen && this.sessions.get(id) === s;
    const queue = (label: string, job: () => Promise<void>): void => {
      s.queue = s.queue.then(job).catch((err: unknown) => {
        this.host.log.error({ err, account_id: id, job: label }, 'event handling failed');
      });
    };

    sock.ev.on('creds.update', () => {
      if (s.wiped) return; // never recreate a wiped auth folder
      bundle.saveCreds().catch((err: unknown) => this.host.log.error({ err, account_id: id }, 'saving credentials failed'));
    });
    sock.ev.on('connection.update', (update) => {
      if (s.generation !== gen) return;
      void this.onConnection(s, gen, update).catch((err: unknown) =>
        this.host.log.error({ err, account_id: id }, 'connection update handling failed'),
      );
    });
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (!current() || type !== 'notify') return;
      for (const m of messages) queue('message', () => this.onMessage(s, m));
    });
    sock.ev.on('messages.update', (updates) => {
      if (!current()) return;
      queue('status', () => this.onStatus(s, updates));
    });
    sock.ev.on('contacts.upsert', (list) => {
      if (!current()) return;
      queue('contacts', () => this.onContacts(s, list));
    });
    sock.ev.on('contacts.update', (list) => {
      if (!current()) return;
      queue('contacts', () => this.onContacts(s, list));
    });
    sock.ev.on('call', (calls) => {
      if (!current()) return;
      queue('call', () => this.onCalls(s, calls));
    });
  }

  private async onConnection(s: Session, gen: number, u: Partial<ConnectionState>): Promise<void> {
    const id = s.accountId;
    if (u.qr) {
      s.qrReady.resolve();
      if (s.method === 'qr' && !s.closing) {
        const qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
        if (!s.closing && s.generation === gen) this.host.connection(id, { state: 'qr', qr });
      }
    }
    if (u.connection === 'open') {
      if (s.closing) return;
      s.open = true;
      s.attempt = 0;
      const user = s.sock?.user;
      this.host.connection(id, {
        state: 'connected',
        phone: phoneFromUserId(user?.id),
        name: user?.name ?? user?.notify ?? null,
        platform: s.sock?.authState?.creds?.platform ?? null,
      });
      this.host.log.info({ account_id: id }, 'WhatsApp connected');
    } else if (u.connection === 'close') {
      s.open = false;
      s.sock = null;
      if (s.closing || this.sessions.get(id) !== s) return;
      await this.onClose(s, u.lastDisconnect?.error);
    }
  }

  private async onClose(s: Session, err: unknown): Promise<void> {
    const id = s.accountId;
    const code = statusCodeOf(err);
    const { action, reason } = classifyClose(code, s.paired());
    this.host.log.warn({ account_id: id, status_code: code, reason, action, error: errorMessage(err) }, 'WhatsApp connection closed');
    const statusCode = code !== undefined ? { status_code: code } : {};
    switch (action) {
      case 'logged_out':
        s.closing = true;
        s.wiped = true;
        this.sessions.delete(id);
        await removeDir(this.authPath(id)).catch((e: unknown) => this.host.log.error({ err: e, account_id: id }, 'auth wipe failed'));
        this.forgetCaches(id);
        this.host.connection(id, { state: 'logged_out', reason, ...statusCode, final: true });
        return;
      case 'stop':
        s.closing = true;
        this.sessions.delete(id);
        this.host.connection(id, { state: 'disconnected', reason, ...statusCode, final: true });
        return;
      case 'restart':
        this.host.connection(id, { state: 'connecting', reason, ...statusCode, retry_in_s: 0 });
        s.reconnectTimer = setTimeout(() => {
          s.reconnectTimer = null;
          void this.start(s);
        }, 0);
        return;
      case 'reconnect':
        this.scheduleReconnect(s, reason, code);
        return;
    }
  }

  private scheduleReconnect(s: Session, reason: string, code?: number): void {
    const schedule = this.cfg.reconnectBackoffMs;
    const wait = schedule[Math.min(s.attempt, schedule.length - 1)] ?? 60_000;
    s.attempt++;
    this.host.connection(s.accountId, {
      state: 'connecting',
      reason,
      ...(code !== undefined ? { status_code: code } : {}),
      retry_in_s: Math.round(wait / 1000),
    });
    if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
    s.reconnectTimer = setTimeout(() => {
      s.reconnectTimer = null;
      void this.start(s);
    }, wait);
  }

  /** Stop a session without emitting anything; returns the socket that was open (if any). */
  private detach(accountId: string): Session | undefined {
    const s = this.sessions.get(accountId);
    if (!s) return undefined;
    s.closing = true;
    if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
    s.reconnectTimer = null;
    this.sessions.delete(accountId);
    return s;
  }

  async disconnect(accountId: string): Promise<void> {
    const s = this.detach(accountId);
    if (!s) return;
    const sock = s.sock;
    s.sock = null;
    s.open = false;
    if (sock) await withTimeout(sock.end(undefined), 5000).catch(() => undefined);
    this.host.connection(accountId, { state: 'disconnected', reason: 'manual', final: true });
  }

  async logout(accountId: string): Promise<void> {
    const s = this.detach(accountId);
    if (s) {
      s.wiped = true;
      const sock = s.sock;
      const wasOpen = s.open;
      s.sock = null;
      s.open = false;
      if (sock && wasOpen) {
        await withTimeout(sock.logout(), 10_000).catch((err: unknown) =>
          this.host.log.warn({ err: errorMessage(err), account_id: accountId }, 'logout request failed; wiping locally'),
        );
      } else if (sock) {
        await withTimeout(sock.end(undefined), 5000).catch(() => undefined);
      }
    } else if (await this.hasSession(accountId)) {
      // not connected but paired: connect quietly so WhatsApp removes the linked device too
      await this.remoteLogout(accountId).catch((err: unknown) =>
        this.host.log.warn({ err: errorMessage(err), account_id: accountId }, 'remote logout failed; wiping locally'),
      );
    }
    await removeDir(this.authPath(accountId));
    this.forgetCaches(accountId);
    this.host.connection(accountId, { state: 'logged_out', reason: 'manual_logout', final: true });
    this.host.connection(accountId, { state: 'disconnected', reason: 'manual', final: true });
  }

  private async remoteLogout(accountId: string): Promise<void> {
    const bundle = await this.factory({
      accountId,
      authPath: this.authPath(accountId),
      logger: this.baileysLogger(accountId),
      getMessage: async () => undefined,
    });
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 20_000);
      bundle.sock.ev.on('connection.update', (u) => {
        if (u.connection === 'open' || u.connection === 'close') {
          clearTimeout(timer);
          resolve(u.connection === 'open');
        }
      });
    });
    if (opened) await withTimeout(bundle.sock.logout(), 10_000).catch(() => undefined);
    else await bundle.sock.end(undefined).catch(() => undefined);
  }

  isOpen(accountId: string): boolean {
    const s = this.sessions.get(accountId);
    return Boolean(s && s.open && s.sock && !s.closing);
  }

  isActive(accountId: string): boolean {
    return this.sessions.has(accountId);
  }

  async hasSession(accountId: string): Promise<boolean> {
    try {
      const raw = await fsp.readFile(join(this.authPath(accountId), 'creds.json'), 'utf8');
      const creds = JSON.parse(raw) as { account?: unknown };
      return Boolean(creds.account);
    } catch {
      return false;
    }
  }

  async forget(accountId: string): Promise<void> {
    const s = this.detach(accountId);
    if (s?.sock) await s.sock.end(undefined).catch(() => undefined);
    if (s) s.wiped = true;
    await removeDir(this.authPath(accountId));
    this.forgetCaches(accountId);
  }

  private forgetCaches(accountId: string): void {
    this.recent.delete(accountId);
    this.contacts.delete(accountId);
    this.statusSeen.delete(accountId);
  }

  async shutdown(): Promise<void> {
    const ends: Promise<unknown>[] = [];
    for (const id of [...this.sessions.keys()]) {
      const s = this.detach(id);
      if (s?.sock) ends.push(withTimeout(s.sock.end(undefined), 3000).catch(() => undefined));
    }
    await Promise.allSettled(ends);
  }

  // ---- pairing ----------------------------------------------------------------------------------------------

  async pair(accountId: string, phone: string): Promise<string> {
    const digits = digitsOf(phone);
    if (!digits) throw new GatewayError(400, 'invalid_request', 'phone is required');
    let s = this.sessions.get(accountId);
    if (s?.open) throw new GatewayError(409, 'already_connected', 'account is already connected');
    if (s && s.paired()) throw new GatewayError(409, 'already_paired', 'account is already paired; it is reconnecting');
    if (!s) {
      await this.connect(accountId, { method: 'pairing' });
      s = this.sessions.get(accountId);
    } else {
      s.method = 'pairing';
    }
    if (!s) throw notConnected(accountId);
    await withTimeout(s.qrReady.promise, 30_000, 'pairing_unavailable');
    const sock = s.sock;
    if (!sock) throw notConnected(accountId);
    const code = await sock.requestPairingCode(digits);
    const formatted = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    this.host.connection(accountId, { state: 'qr', pairing_code: formatted });
    return formatted;
  }

  // ---- operations -------------------------------------------------------------------------------------------

  private requireSock(accountId: string): WASocket {
    const s = this.sessions.get(accountId);
    if (!s || !s.open || !s.sock || s.closing) throw notConnected(accountId);
    return s.sock;
  }

  async check(accountId: string, phones: string[]): Promise<CheckResult[]> {
    this.requireSock(accountId);
    const size = this.cfg.checkChunkSize;
    const results: CheckResult[] = [];
    for (let i = 0; i < phones.length; i += size) {
      const part = phones.slice(i, i + size);
      if (i > 0 && this.cfg.checkChunkPauseMs > 0) await sleep(this.cfg.checkChunkPauseMs);
      try {
        const sock = this.requireSock(accountId);
        const found = await withTimeout(sock.onWhatsApp(...part.map((p) => digitsOf(p))), 30_000);
        if (!found) throw new Error('no result');
        const existing = found.filter((f) => f.exists);
        const byDigits = new Map(existing.map((f) => [digitsOf(f.jid), jidNormalizedUser(f.jid)]));
        for (const phone of part) {
          let jid = byDigits.get(digitsOf(phone)) ?? null;
          if (!jid && part.length === 1 && existing.length === 1) jid = jidNormalizedUser(existing[0]!.jid);
          results.push({ phone, exists: jid !== null, jid });
        }
      } catch (err) {
        this.host.log.warn({ account_id: accountId, error: errorMessage(err), count: part.length }, 'number check failed for a chunk');
        for (const phone of part) results.push({ phone, exists: null, jid: null, error: 'check_failed' });
      }
    }
    return results;
  }

  async profile(accountId: string, jid: string): Promise<ProfileResult> {
    const sock = this.requireSock(accountId);
    const [biz, status, picture] = await Promise.allSettled([
      withTimeout(sock.getBusinessProfile(jid), 10_000),
      withTimeout(sock.fetchStatus(jid), 10_000),
      withTimeout(sock.profilePictureUrl(jid, 'image'), 10_000),
    ]);
    const business = biz.status === 'fulfilled' && biz.value ? biz.value : null;
    let about: string | null = null;
    if (status.status === 'fulfilled' && status.value) {
      const entry = status.value[0]?.status as { status?: string | null } | null | undefined;
      about = entry?.status || null;
    }
    const contact = this.cache(this.contacts, accountId).get(jidNormalizedUser(jid));
    return {
      jid,
      business_name: contact?.verifiedName ?? null,
      about,
      name: contact?.notify ?? contact?.name ?? null,
      picture_url: picture.status === 'fulfilled' ? picture.value ?? null : null,
      is_business: biz.status === 'fulfilled' ? Boolean(business) : null,
      business: business
        ? {
            description: business.description || null,
            category: business.category ?? null,
            email: business.email ?? null,
            website: business.website ?? [],
            address: business.address ?? null,
          }
        : null,
    };
  }

  async presence(accountId: string, jid: string, state: PresenceState): Promise<void> {
    const sock = this.requireSock(accountId);
    if (state === 'available' || state === 'unavailable') await sock.sendPresenceUpdate(state);
    else await sock.sendPresenceUpdate(state, jid);
  }

  async send(accountId: string, request: SendRequest): Promise<SendResult> {
    const sock = this.requireSock(accountId);
    let content: AnyMessageContent;
    if (request.media) {
      const m = request.media;
      const url = { url: m.path };
      const caption = m.caption ?? request.text;
      switch (outboundKind(m.mime)) {
        case 'image':
          content = { image: url, mimetype: m.mime, ...(caption ? { caption } : {}) };
          break;
        case 'video':
          content = { video: url, mimetype: m.mime, ...(caption ? { caption } : {}) };
          break;
        case 'audio':
          content = { audio: url, mimetype: m.mime, ptt: false };
          break;
        default:
          content = {
            document: url,
            mimetype: m.mime,
            fileName: m.file_name ?? basename(m.path),
            ...(caption ? { caption } : {}),
          };
      }
    } else {
      content = { text: request.text ?? '', linkPreview: null };
    }
    const options: MiscMessageGenerationOptions = {};
    if (request.quoted) options.quoted = this.quotedMessage(accountId, request.jid, request.quoted);
    let msg: WAMessage | undefined;
    try {
      msg = await withTimeout(sock.sendMessage(request.jid, content, options), request.media ? 180_000 : 60_000, 'send_timeout');
    } catch (err) {
      if (err instanceof GatewayError) throw err;
      const code = statusCodeOf(err);
      if (code === DisconnectReason.connectionClosed || code === DisconnectReason.connectionLost) throw notConnected(accountId);
      throw new GatewayError(502, 'wa_error', errorMessage(err));
    }
    if (!msg?.key?.id) throw new GatewayError(502, 'wa_error', 'WhatsApp did not return a message id');
    boundedSet(this.cache(this.recent, accountId), msg.key.id, msg, RECENT_LIMIT);
    return { wa_message_id: msg.key.id, timestamp: toNumber(msg.messageTimestamp) || nowSeconds() };
  }

  private quotedMessage(accountId: string, jid: string, q: NonNullable<SendRequest['quoted']>): WAMessage {
    const cached = this.cache(this.recent, accountId).get(q.wa_message_id);
    if (cached) return cached;
    return {
      key: { remoteJid: jid, id: q.wa_message_id, fromMe: q.from_me ?? false },
      message: { conversation: q.text ?? '' },
    };
  }

  async read(accountId: string, jid: string, waMessageIds: string[]): Promise<void> {
    const sock = this.requireSock(accountId);
    const recent = this.cache(this.recent, accountId);
    const keys: WAMessageKey[] = waMessageIds.map((id) => recent.get(id)?.key ?? { remoteJid: jid, id, fromMe: false });
    await sock.readMessages(keys);
  }

  // ---- inbound events ---------------------------------------------------------------------------------------

  /** Phone-number JID for a chat (LID chats are mapped back to the number when WhatsApp tells us). */
  private async resolveJid(s: Session, remote: string, alt?: string | null): Promise<{ jid: string; lid?: string }> {
    if (isLidUser(remote)) {
      const lid = jidNormalizedUser(remote);
      if (alt && isPnUser(alt)) return { jid: jidNormalizedUser(alt), lid };
      try {
        const pn = await s.sock?.signalRepository?.lidMapping?.getPNForLID(remote);
        if (pn) return { jid: jidNormalizedUser(pn), lid };
      } catch {
        /* mapping unknown */
      }
      return { jid: lid, lid };
    }
    const jid = jidNormalizedUser(remote);
    return alt && isLidUser(alt) ? { jid, lid: jidNormalizedUser(alt) } : { jid };
  }

  private async onMessage(s: Session, msg: WAMessage): Promise<void> {
    const id = s.accountId;
    const key = msg.key;
    const remote = key.remoteJid;
    if (!key.id || !remote || isIgnoredJid(remote)) return;
    boundedSet(this.cache(this.recent, id), key.id, msg, RECENT_LIMIT);
    const described = describeMessage(msg);
    if (described.kind === 'skip') return;
    const { jid, lid } = await this.resolveJid(s, remote, key.remoteJidAlt);
    if (!key.fromMe && (msg.pushName || msg.verifiedBizName)) {
      const contacts = this.cache(this.contacts, id);
      const prev = contacts.get(jid) ?? {};
      boundedSet(
        contacts,
        jid,
        {
          ...prev,
          ...(msg.pushName ? { notify: msg.pushName } : {}),
          ...(msg.verifiedBizName ? { verifiedName: msg.verifiedBizName } : {}),
        },
        CONTACTS_LIMIT,
      );
    }
    const base: Record<string, unknown> = {
      wa_message_id: key.id,
      jid,
      ...(lid ? { lid } : {}),
      from_me: Boolean(key.fromMe),
      push_name: key.fromMe ? null : msg.pushName ?? null,
      timestamp: toNumber(msg.messageTimestamp) || nowSeconds(),
    };
    if (described.kind === 'reaction') {
      this.host.emit('message.reaction', id, {
        ...base,
        target_wa_message_id: described.target,
        emoji: described.emoji,
        removed: described.emoji === '',
      });
      return;
    }
    const payload: Record<string, unknown> = {
      ...base,
      text: described.text,
      ...(described.quoted ? { quoted_wa_message_id: described.quoted } : {}),
      raw: {
        key: {
          remoteJid: remote,
          fromMe: Boolean(key.fromMe),
          id: key.id,
          ...(key.remoteJidAlt ? { remoteJidAlt: key.remoteJidAlt } : {}),
          ...(key.participant ? { participant: key.participant } : {}),
          ...(key.addressingMode ? { addressingMode: key.addressingMode } : {}),
        },
        type: described.contentType,
        ...(msg.verifiedBizName ? { verified_biz_name: msg.verifiedBizName } : {}),
      },
    };
    if (described.media) Object.assign(payload, await this.downloadMedia(s, msg, described.media));
    this.host.log.debug({ account_id: id, wa_message_id: key.id, text: described.text }, 'message');
    this.host.emit(key.fromMe ? 'message.sent_elsewhere' : 'message.received', id, payload);
  }

  private async downloadMedia(s: Session, msg: WAMessage, meta: DescribedMedia): Promise<Record<string, unknown>> {
    const info: Record<string, unknown> = { kind: meta.kind, mime: meta.mime };
    if (meta.file_name) info.file_name = meta.file_name;
    if (meta.seconds) info.seconds = meta.seconds;
    if (meta.ptt !== undefined) info.ptt = meta.ptt;
    const max = this.cfg.maxInboundMediaBytes;
    if (meta.size !== undefined && meta.size > max) {
      return { media: { ...info, size: meta.size }, media_error: 'too_large' };
    }
    try {
      const buffer = await withTimeout(
        downloadMediaMessage(msg, 'buffer', {}, {
          logger: this.baileysLogger(s.accountId),
          reuploadRequest: (m) => {
            if (!s.sock) throw new Error('socket closed');
            return s.sock.updateMediaMessage(m);
          },
        }),
        120_000,
        'media_timeout',
      );
      if (buffer.length > max) return { media: { ...info, size: buffer.length }, media_error: 'too_large' };
      const path = await saveInboundMedia(
        this.cfg.mediaDir,
        s.accountId,
        msg.key.id ?? `media-${Date.now()}`,
        extensionFor(meta.mime, meta.file_name),
        buffer,
      );
      return { media: { path, ...info, size: buffer.length } };
    } catch (err) {
      this.host.log.warn({ account_id: s.accountId, wa_message_id: msg.key.id, error: errorMessage(err) }, 'media download failed');
      return { media: info, media_error: errorMessage(err) };
    }
  }

  private async onStatus(s: Session, updates: WAMessageUpdate[]): Promise<void> {
    const seen = this.cache(this.statusSeen, s.accountId);
    for (const { key, update } of updates) {
      const status = mapStatus(update.status);
      if (!status || !key.id || !key.remoteJid || isIgnoredJid(key.remoteJid)) continue;
      const dedupeKey = `${key.id}:${status}`;
      if (seen.has(dedupeKey)) continue;
      boundedSet(seen, dedupeKey, true, STATUS_SEEN_LIMIT);
      const { jid, lid } = await this.resolveJid(s, key.remoteJid, key.remoteJidAlt);
      const ts = update.messageTimestamp ? toNumber(update.messageTimestamp) : 0;
      this.host.emit('message.status', s.accountId, {
        wa_message_id: key.id,
        jid,
        ...(lid ? { lid } : {}),
        from_me: Boolean(key.fromMe),
        status,
        timestamp: ts > 0 ? ts : nowSeconds(),
      });
    }
  }

  private async onContacts(s: Session, list: Partial<Contact>[]): Promise<void> {
    const contacts = this.cache(this.contacts, s.accountId);
    for (const c of list) {
      if (!c.id || isIgnoredJid(c.id)) continue;
      let jid: string;
      let lid: string | undefined;
      if (isLidUser(c.id)) {
        ({ jid, lid } = await this.resolveJid(s, c.id, c.phoneNumber));
      } else {
        jid = jidNormalizedUser(c.id);
        lid = c.lid ? jidNormalizedUser(c.lid) : undefined;
      }
      const prev = contacts.get(jid) ?? {};
      const next: ContactInfo = { ...prev };
      if (c.name) next.name = c.name;
      if (c.notify) next.notify = c.notify;
      if (c.verifiedName) next.verifiedName = c.verifiedName;
      boundedSet(contacts, jid, next, CONTACTS_LIMIT);
      const changed = next.name !== prev.name || next.notify !== prev.notify || next.verifiedName !== prev.verifiedName;
      if (!changed) continue;
      this.host.emit('contact.update', s.accountId, {
        jid,
        ...(lid ? { lid } : {}),
        name: next.name ?? null,
        notify: next.notify ?? null,
        verified_name: next.verifiedName ?? null,
      });
    }
  }

  private async onCalls(s: Session, calls: WACallEvent[]): Promise<void> {
    for (const c of calls) {
      if (c.status !== 'offer' || c.isGroup) continue;
      const from = c.callerPn && isPnUser(c.callerPn) ? c.callerPn : c.from;
      if (!from || isIgnoredJid(from)) continue;
      const { jid, lid } = await this.resolveJid(s, from);
      const date = c.date instanceof Date ? c.date : new Date();
      this.host.emit('call.received', s.accountId, {
        jid,
        ...(lid ? { lid } : {}),
        call_id: c.id,
        is_video: Boolean(c.isVideo),
        offline: Boolean(c.offline),
        timestamp: Math.floor(date.getTime() / 1000),
      });
    }
  }
}
