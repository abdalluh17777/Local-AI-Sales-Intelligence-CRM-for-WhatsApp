// Account registry: the list of WhatsApp accounts this gateway owns, persisted to data\accounts.json (atomic
// replace on every change), plus each account's runtime state (status, current QR, last error).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from './log.js';
import {
  GatewayError,
  type AccountStatus,
  type AccountStatusView,
  type AccountView,
  type ConnectionChange,
} from './types.js';
import { shortId, writeFileAtomicSync } from './util.js';

/** What survives a restart. */
export interface StoredAccount {
  id: string;
  label: string;
  phone: string | null;
  name: string | null;
  created_at: string;
  last_connected_at: string | null;
  /** Reconnect on gateway start (set when the account connects; cleared by disconnect/logout/terminal errors). */
  auto_connect: boolean;
}

export interface Account extends StoredAccount {
  status: AccountStatus;
  platform: string | null;
  last_error: string | null;
  qr: string | null;
  qr_expires_at: number | null;
  pairing_code: string | null;
}

const STORED_KEYS: (keyof StoredAccount)[] = [
  'id',
  'label',
  'phone',
  'name',
  'created_at',
  'last_connected_at',
  'auto_connect',
];

export const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export class AccountRegistry {
  private readonly accounts = new Map<string, Account>();

  constructor(
    private readonly file: string,
    private readonly log: Logger,
    private readonly qrTtlMs: number,
  ) {}

  load(): this {
    mkdirSync(dirname(this.file), { recursive: true });
    if (!existsSync(this.file)) return this;
    let parsed: { accounts?: Partial<StoredAccount>[] };
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^﻿/, '')) as typeof parsed;
    } catch (err) {
      // keep the unreadable file for inspection and start empty rather than refusing to start
      this.log.error({ err, file: this.file }, 'accounts.json unreadable; starting with no accounts');
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try {
        writeFileAtomicSync(backup, readFileSync(this.file, 'utf8'));
      } catch {
        /* ignore */
      }
      return this;
    }
    for (const a of parsed.accounts ?? []) {
      if (!a.id || !ACCOUNT_ID_RE.test(a.id)) continue;
      this.accounts.set(a.id, {
        id: a.id,
        label: a.label ?? a.id,
        phone: a.phone ?? null,
        name: a.name ?? null,
        created_at: a.created_at ?? new Date().toISOString(),
        last_connected_at: a.last_connected_at ?? null,
        auto_connect: a.auto_connect ?? false,
        status: 'disconnected',
        platform: null,
        last_error: null,
        qr: null,
        qr_expires_at: null,
        pairing_code: null,
      });
    }
    return this;
  }

  list(): Account[] {
    return [...this.accounts.values()];
  }

  get(id: string): Account | undefined {
    return this.accounts.get(id);
  }

  require(id: string): Account {
    const a = this.accounts.get(id);
    if (!a) throw new GatewayError(404, 'account_not_found', `no account with id ${id}`);
    return a;
  }

  /** Zero-based position in creation order (the fake driver derives its phone number from it). */
  index(id: string): number {
    return [...this.accounts.keys()].indexOf(id);
  }

  create(label: string, id?: string): Account {
    let newId = id;
    if (newId !== undefined) {
      if (!ACCOUNT_ID_RE.test(newId)) throw new GatewayError(400, 'invalid_request', 'invalid account id');
      if (this.accounts.has(newId)) throw new GatewayError(409, 'account_exists', `account ${newId} already exists`);
    } else {
      do newId = shortId();
      while (this.accounts.has(newId));
    }
    const account: Account = {
      id: newId,
      label,
      phone: null,
      name: null,
      created_at: new Date().toISOString(),
      last_connected_at: null,
      auto_connect: false,
      status: 'disconnected',
      platform: null,
      last_error: null,
      qr: null,
      qr_expires_at: null,
      pairing_code: null,
    };
    this.accounts.set(newId, account);
    this.save();
    return account;
  }

  remove(id: string): void {
    if (this.accounts.delete(id)) this.save();
  }

  /** Apply a change; persists only when a stored field actually changed. */
  patch(id: string, change: Partial<Account>): Account | undefined {
    const a = this.accounts.get(id);
    if (!a) return undefined;
    let dirty = false;
    for (const [k, v] of Object.entries(change) as [keyof Account, unknown][]) {
      if (a[k] === v) continue;
      (a as unknown as Record<string, unknown>)[k] = v;
      if (STORED_KEYS.includes(k as keyof StoredAccount)) dirty = true;
    }
    if (dirty) this.save();
    return a;
  }

  /** Apply a driver connection change to the account's runtime state. */
  applyConnection(id: string, change: ConnectionChange): Account | undefined {
    const a = this.accounts.get(id);
    if (!a) return undefined;
    const patch: Partial<Account> = { status: change.state };
    if (change.state === 'qr') {
      if (change.qr) {
        patch.qr = change.qr;
        patch.qr_expires_at = Date.now() + this.qrTtlMs;
      }
      if (change.pairing_code) patch.pairing_code = change.pairing_code;
    } else {
      patch.qr = null;
      patch.qr_expires_at = null;
      patch.pairing_code = null;
    }
    if (change.state === 'connected') {
      if (change.phone !== undefined) patch.phone = change.phone;
      if (change.name !== undefined) patch.name = change.name;
      if (change.platform !== undefined) patch.platform = change.platform;
      patch.last_connected_at = new Date().toISOString();
      patch.last_error = null;
      patch.auto_connect = true;
    } else if (change.reason && change.reason !== 'manual') {
      patch.last_error = change.reason;
    }
    if (change.state === 'logged_out' || change.final) patch.auto_connect = false;
    return this.patch(id, patch);
  }

  currentQr(id: string): { qr: string | null; expires_at: string | null; pairing_code: string | null } {
    const a = this.require(id);
    const valid = a.status === 'qr' && a.qr !== null && a.qr_expires_at !== null && a.qr_expires_at > Date.now();
    return {
      qr: valid ? a.qr : null,
      expires_at: valid && a.qr_expires_at ? new Date(a.qr_expires_at).toISOString() : null,
      pairing_code: a.status === 'qr' ? a.pairing_code : null,
    };
  }

  static view(a: Account): AccountView {
    return { id: a.id, label: a.label, phone: a.phone, status: a.status };
  }

  static statusView(a: Account): AccountStatusView {
    return {
      status: a.status,
      phone: a.phone,
      name: a.name,
      platform: a.platform,
      last_connected_at: a.last_connected_at,
      last_error: a.last_error,
    };
  }

  private save(): void {
    const accounts = this.list().map((a) => {
      const stored: Record<string, unknown> = {};
      for (const k of STORED_KEYS) stored[k] = a[k];
      return stored;
    });
    writeFileAtomicSync(this.file, JSON.stringify({ version: 1, accounts }, null, 2) + '\n');
  }
}
