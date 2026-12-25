// The interface both WhatsApp drivers implement: the real Baileys driver (wa.ts) and the fake one (fake.ts).
// Drivers own the protocol only; the server validates requests, applies typing delays and media-path rules,
// and the DriverHost turns driver callbacks into account state and webhook events.
import type { Config } from './config.js';
import type { Logger } from './log.js';
import type {
  CheckResult,
  ConnectionChange,
  ConnectMethod,
  EventType,
  PresenceState,
  ProfileResult,
  SendRequest,
  SendResult,
} from './types.js';

export interface DriverHost {
  readonly config: Config;
  readonly log: Logger;
  /** Store a connection change for the account and emit a `connection.update` event. */
  connection(accountId: string, change: ConnectionChange): void;
  /** Emit any other event (payloads always carry `account_id`). */
  emit(type: Exclude<EventType, 'connection.update'>, accountId: string, payload: Record<string, unknown>): void;
  /** Zero-based creation index of the account (-1 when unknown). */
  accountIndex(accountId: string): number;
}

export interface ConnectOptions {
  method: ConnectMethod;
  /** Phone for the pairing-code method (digits or E.164). */
  phone?: string;
}

export interface FakeInbound {
  jid: string;
  text: string;
  push_name?: string;
  quoted_wa_message_id?: string;
}

export interface WaDriver {
  readonly kind: 'baileys' | 'fake';
  /** Start (or keep) the socket. Idempotent: a second call while active does nothing. */
  connect(accountId: string, options: ConnectOptions): Promise<void>;
  /** Request a pairing code for `phone`, starting the socket in pairing mode if needed. */
  pair(accountId: string, phone: string): Promise<string>;
  /** Close the socket without logging out; the session stays on disk. */
  disconnect(accountId: string): Promise<void>;
  /** Log out from WhatsApp (when connected) and wipe the auth folder. */
  logout(accountId: string): Promise<void>;
  /** The socket is open and usable. */
  isOpen(accountId: string): boolean;
  /** A socket exists, is starting, or a reconnect is scheduled. */
  isActive(accountId: string): boolean;
  /** A stored, paired session exists (used for auto-connect at start-up). */
  hasSession(accountId: string): Promise<boolean>;
  check(accountId: string, phones: string[]): Promise<CheckResult[]>;
  profile(accountId: string, jid: string): Promise<ProfileResult>;
  presence(accountId: string, jid: string, state: PresenceState): Promise<void>;
  send(accountId: string, request: SendRequest): Promise<SendResult>;
  read(accountId: string, jid: string, waMessageIds: string[]): Promise<void>;
  /** Forget everything about the account (auth folder, caches); the account must be inactive. */
  forget(accountId: string): Promise<void>;
  /** Close every socket and cancel every timer; emits nothing. */
  shutdown(): Promise<void>;
  /** Fake driver only: simulate an inbound message. */
  injectInbound?(accountId: string, message: FakeInbound): Promise<{ wa_message_id: string }>;
}
