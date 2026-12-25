// Fake WhatsApp driver (FAKE_WA=1): deterministic behaviour for API tests and UI work without a phone.
//   connect  -> QR event at once, "connected" 1500 ms later, phone +966500000000 + account index
//   check    -> exists unless the number ends with 0
//   send     -> statuses sent (+200 ms), delivered (+1200), read (+3000); ...8 stays delivered; ...7 fails
//   replies  -> 5000 ms after a text send, by the destination's last digit (1, 2, 3, 4, 9; others silent)
// FAKE_FAST=1 divides every delay by 20. All timers are tracked and cancelled on disconnect and shutdown.
import QRCode from 'qrcode';
import type { ConnectOptions, DriverHost, FakeInbound, WaDriver } from './driver.js';
import type {
  CheckResult,
  PresenceState,
  ProfileResult,
  SendRequest,
  SendResult,
} from './types.js';
import { GatewayError, notConnected } from './types.js';
import { digitsOf, nowSeconds, ulid } from './util.js';

export const FAKE_PUSH_NAME = 'عميل تجريبي';
export const FAKE_REPLIES: Record<string, string> = {
  '1': 'مهتم، أرسلوا التفاصيل والأسعار',
  '2': 'ليس الآن، تواصلوا بعد شهرين',
  '3': 'تواصلوا مع م. خالد مدير المشاريع 0551234567',
  '4': 'ما هي المنصة بالضبط؟ وهل تدعم التطبيق الجوال؟',
  '9': 'توقف',
};
export const FAKE_PAIRING_CODE = 'FAKE-2026';

type FakeState = 'qr' | 'connecting' | 'connected';

interface FakeSession {
  state: FakeState;
  timers: Set<NodeJS.Timeout>;
}

export interface PresenceRecord {
  account_id: string;
  jid: string;
  state: PresenceState;
  at: number;
}

export interface SendRecord {
  account_id: string;
  jid: string;
  wa_message_id: string;
  text: string | null;
  media: boolean;
  at: number;
}

export class FakeDriver implements WaDriver {
  readonly kind = 'fake' as const;
  /** Presence calls in order (tests assert composing -> paused -> send). */
  readonly presenceLog: PresenceRecord[] = [];
  readonly sendLog: SendRecord[] = [];
  readonly readLog: { account_id: string; jid: string; ids: string[] }[] = [];
  private readonly sessions = new Map<string, FakeSession>();
  private readonly scale: number;

  constructor(private readonly host: DriverHost) {
    this.scale = host.config.fakeFast ? 1 / 20 : 1;
  }

  private ms(base: number): number {
    return Math.max(1, Math.round(base * this.scale));
  }

  private later(accountId: string, baseMs: number, fn: () => void): void {
    const session = this.sessions.get(accountId);
    if (!session) return;
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      try {
        fn();
      } catch (err) {
        this.host.log.error({ err, account_id: accountId }, 'fake driver timer failed');
      }
    }, this.ms(baseMs));
    session.timers.add(timer);
  }

  private clearSession(accountId: string): boolean {
    const session = this.sessions.get(accountId);
    if (!session) return false;
    for (const t of session.timers) clearTimeout(t);
    this.sessions.delete(accountId);
    return true;
  }

  private phoneOf(accountId: string): string {
    const index = Math.max(0, this.host.accountIndex(accountId));
    return `+${966500000000 + index}`;
  }

  private goConnected(accountId: string): void {
    const session = this.sessions.get(accountId);
    if (!session) return;
    session.state = 'connected';
    this.host.connection(accountId, {
      state: 'connected',
      phone: this.phoneOf(accountId),
      name: 'Demo Number',
      platform: 'fake',
    });
  }

  async connect(accountId: string, options: ConnectOptions): Promise<void> {
    if (this.sessions.has(accountId)) return; // already connecting or connected
    const session: FakeSession = { state: 'connecting', timers: new Set() };
    this.sessions.set(accountId, session);
    if (options.method === 'pairing') {
      this.host.connection(accountId, { state: 'connecting' });
      return; // waits for pair()
    }
    const qr = await QRCode.toDataURL(`SALESAI-FAKE-${accountId}`, { margin: 1, width: 256 });
    if (this.sessions.get(accountId) !== session) return; // disconnected meanwhile
    session.state = 'qr';
    this.host.connection(accountId, { state: 'qr', qr });
    this.later(accountId, 1500, () => this.goConnected(accountId));
  }

  async pair(accountId: string, phone: string): Promise<string> {
    if (!digitsOf(phone)) throw new GatewayError(400, 'invalid_request', 'phone is required');
    const existing = this.sessions.get(accountId);
    if (existing?.state === 'connected') throw new GatewayError(409, 'already_connected', 'account is already connected');
    if (!existing) await this.connect(accountId, { method: 'pairing' });
    const session = this.sessions.get(accountId);
    if (!session) throw notConnected(accountId);
    session.state = 'qr';
    this.host.connection(accountId, { state: 'qr', pairing_code: FAKE_PAIRING_CODE });
    this.later(accountId, 1500, () => this.goConnected(accountId));
    return FAKE_PAIRING_CODE;
  }

  async disconnect(accountId: string): Promise<void> {
    if (this.clearSession(accountId)) {
      this.host.connection(accountId, { state: 'disconnected', reason: 'manual', final: true });
    }
  }

  async logout(accountId: string): Promise<void> {
    this.clearSession(accountId);
    this.host.connection(accountId, { state: 'logged_out', reason: 'manual_logout', final: true });
    this.host.connection(accountId, { state: 'disconnected', reason: 'manual', final: true });
  }

  isOpen(accountId: string): boolean {
    return this.sessions.get(accountId)?.state === 'connected';
  }

  isActive(accountId: string): boolean {
    return this.sessions.has(accountId);
  }

  async hasSession(): Promise<boolean> {
    return true;
  }

  private requireOpen(accountId: string): void {
    if (!this.isOpen(accountId)) throw notConnected(accountId);
  }

  async check(accountId: string, phones: string[]): Promise<CheckResult[]> {
    this.requireOpen(accountId);
    return phones.map((phone) => {
      const digits = digitsOf(phone);
      const exists = !digits.endsWith('0');
      return { phone, exists, jid: exists ? `${digits}@s.whatsapp.net` : null };
    });
  }

  async profile(accountId: string, jid: string): Promise<ProfileResult> {
    this.requireOpen(accountId);
    const business = digitsOf(jid).endsWith('1');
    return {
      jid,
      business_name: business ? 'شركة تجريبية للتطوير' : null,
      about: business ? 'نطور مشاريع سكنية' : null,
      name: null,
      picture_url: null,
      is_business: business,
      business: business
        ? { description: 'نطور مشاريع سكنية', category: 'Real Estate', email: null, website: [], address: null }
        : null,
    };
  }

  async presence(accountId: string, jid: string, state: PresenceState): Promise<void> {
    this.requireOpen(accountId);
    this.presenceLog.push({ account_id: accountId, jid, state, at: Date.now() });
  }

  async send(accountId: string, request: SendRequest): Promise<SendResult> {
    this.requireOpen(accountId);
    const waMessageId = `FAKE-${ulid()}`;
    const timestamp = nowSeconds();
    const { jid } = request;
    const last = digitsOf(jid).slice(-1);
    this.sendLog.push({
      account_id: accountId,
      jid,
      wa_message_id: waMessageId,
      text: request.text ?? request.media?.caption ?? null,
      media: Boolean(request.media),
      at: Date.now(),
    });
    const status = (s: string, extra: Record<string, unknown> = {}) => () =>
      this.host.emit('message.status', accountId, {
        wa_message_id: waMessageId,
        jid,
        from_me: true,
        status: s,
        timestamp: nowSeconds(),
        ...extra,
      });
    if (last === '7') {
      this.later(accountId, 200, status('failed', { error: 'fake-failure' }));
    } else {
      this.later(accountId, 200, status('sent'));
      this.later(accountId, 1200, status('delivered'));
      if (last !== '8') this.later(accountId, 3000, status('read'));
    }
    const reply = FAKE_REPLIES[last];
    if (reply && !request.media) {
      this.later(accountId, 5000, () => {
        void this.deliverInbound(accountId, { jid, text: reply, push_name: FAKE_PUSH_NAME });
      });
    }
    return { wa_message_id: waMessageId, timestamp };
  }

  async read(accountId: string, jid: string, waMessageIds: string[]): Promise<void> {
    this.requireOpen(accountId);
    this.readLog.push({ account_id: accountId, jid, ids: waMessageIds });
  }

  async forget(accountId: string): Promise<void> {
    this.clearSession(accountId);
  }

  async shutdown(): Promise<void> {
    for (const id of [...this.sessions.keys()]) this.clearSession(id);
  }

  async injectInbound(accountId: string, message: FakeInbound): Promise<{ wa_message_id: string }> {
    this.requireOpen(accountId);
    return this.deliverInbound(accountId, message);
  }

  private async deliverInbound(accountId: string, message: FakeInbound): Promise<{ wa_message_id: string }> {
    const waMessageId = `FAKE-IN-${ulid()}`;
    const jid = `${digitsOf(message.jid)}@s.whatsapp.net`;
    this.host.emit('message.received', accountId, {
      wa_message_id: waMessageId,
      jid,
      from_me: false,
      push_name: message.push_name ?? FAKE_PUSH_NAME,
      timestamp: nowSeconds(),
      text: message.text,
      ...(message.quoted_wa_message_id ? { quoted_wa_message_id: message.quoted_wa_message_id } : {}),
      raw: { key: { remoteJid: jid, fromMe: false, id: waMessageId }, type: 'conversation' },
    });
    return { wa_message_id: waMessageId };
  }
}
