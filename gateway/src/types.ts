// Shared types for the gateway. The HTTP contract and event shapes are documented in README.md.

/** Account status, identical to the API's wa_accounts.status (SPEC section 4). */
export type AccountStatus = 'disconnected' | 'qr' | 'connecting' | 'connected' | 'logged_out';
export type ConnectMethod = 'qr' | 'pairing';
export type PresenceState = 'composing' | 'paused' | 'available' | 'unavailable';
export type MessageStatus = 'sent' | 'delivered' | 'read' | 'played' | 'failed';
export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export const EVENT_TYPES = [
  'connection.update',
  'message.received',
  'message.sent_elsewhere',
  'message.status',
  'message.reaction',
  'contact.update',
  'call.received',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Envelope POSTed to the API webhook. */
export interface GatewayEvent {
  event_id: string;
  type: EventType;
  account_id: string;
  at: string;
  payload: Record<string, unknown>;
}

/** A state change reported by a driver; the server stores it and emits `connection.update`. */
export interface ConnectionChange {
  state: AccountStatus;
  /** QR frame as a PNG data URL (state "qr", method "qr"). */
  qr?: string;
  /** Pairing code "ABCD-EFGH" (state "qr", method "pairing"). */
  pairing_code?: string;
  reason?: string;
  status_code?: number;
  phone?: string | null;
  name?: string | null;
  platform?: string | null;
  /** Seconds until the next reconnect attempt (state "connecting" after a drop). */
  retry_in_s?: number;
  /** True when the driver will not reconnect on its own (terminal disconnect). */
  final?: boolean;
}

export interface AccountView {
  id: string;
  label: string;
  phone: string | null;
  status: AccountStatus;
}

export interface AccountStatusView {
  status: AccountStatus;
  phone: string | null;
  name: string | null;
  platform: string | null;
  last_connected_at: string | null;
  last_error: string | null;
}

export interface CheckResult {
  phone: string;
  /** null when the lookup failed for this number (see `error`). */
  exists: boolean | null;
  jid: string | null;
  error?: string;
}

export interface ProfileResult {
  jid: string;
  business_name: string | null;
  about: string | null;
  name: string | null;
  picture_url: string | null;
  is_business: boolean | null;
  business: {
    description: string | null;
    category: string | null;
    email: string | null;
    website: string[];
    address: string | null;
  } | null;
}

export interface SendMedia {
  /** Absolute path, already validated against the allowed media roots. */
  path: string;
  mime: string;
  caption?: string;
  file_name?: string;
}

export interface QuotedRef {
  wa_message_id: string;
  from_me?: boolean;
  text?: string;
}

export interface SendRequest {
  jid: string;
  text?: string;
  media?: SendMedia;
  quoted?: QuotedRef;
}

export interface SendResult {
  wa_message_id: string;
  timestamp: number;
}

/** Error with an HTTP status and a stable machine code; rendered as {error:{code,message}}. */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export const notConnected = (accountId: string): GatewayError =>
  new GatewayError(503, 'not_connected', `account ${accountId} is not connected to WhatsApp`);
