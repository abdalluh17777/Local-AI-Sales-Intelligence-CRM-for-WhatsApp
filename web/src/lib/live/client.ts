// WebSocket client for live events from the API (WS /api/ws, cookie auth, JSON {type, payload, at}).
// Reconnects with exponential backoff and jitter (1 s → 30 s), reconnects immediately when the browser comes
// back online, and tells listeners when a reconnect happened so they can refetch what they may have missed.
// Close codes from the API (api/app/routers/ws.py): 4401 = not authenticated → stop and run the global 401 handler;
// 4403 = foreign Origin → stop (reconnecting cannot help). The server sends {"type":"ping"} every 30 s.

import type { LiveEvent } from "@/lib/api/contract";
import { notifyUnauthorized } from "@/lib/api/client";

export type LiveStatus = "idle" | "connecting" | "open" | "reconnecting";
export type LiveHandler = (event: LiveEvent) => void;

export interface LiveClientOptions {
  url?: string;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Called after a reconnect (not the first connect): refetch data that may have changed meanwhile. */
  onReconnect?: () => void;
}

export function defaultLiveUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/ws`;
}

export const WILDCARD = "*";
const CLOSE_UNAUTHENTICATED = 4401;
const CLOSE_FORBIDDEN_ORIGIN = 4403;

export class LiveClient {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private everOpened = false;
  private readonly handlers = new Map<string, Set<LiveHandler>>();
  private readonly statusListeners = new Set<() => void>();
  private _status: LiveStatus = "idle";
  private readonly url: string;
  private readonly minDelay: number;
  private readonly maxDelay: number;
  private readonly onReconnect?: () => void;

  constructor(opts: LiveClientOptions = {}) {
    this.url = opts.url ?? defaultLiveUrl();
    this.minDelay = opts.minDelayMs ?? 1000;
    this.maxDelay = opts.maxDelayMs ?? 30000;
    this.onReconnect = opts.onReconnect;
  }

  get status(): LiveStatus {
    return this._status;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    window.addEventListener("online", this.handleOnline);
    this.connect();
  }

  stop(): void {
    this.running = false;
    window.removeEventListener("online", this.handleOnline);
    this.clearTimer();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000, "client stop");
    }
    this.setStatus("idle");
  }

  /** Subscribe to one event type ("*" for every event). Returns the unsubscribe function. */
  subscribe(type: string, handler: LiveHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private connect(): void {
    if (!this.running) return;
    this.clearTimer();
    this.setStatus(this.everOpened || this.attempt > 0 ? "reconnecting" : "connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      const isReconnect = this.everOpened;
      this.attempt = 0;
      this.everOpened = true;
      this.setStatus("open");
      if (isReconnect) this.onReconnect?.();
    };
    ws.onmessage = (msg) => this.dispatch(msg.data);
    ws.onerror = () => {
      /* a close event always follows; reconnect is handled there */
    };
    ws.onclose = (ev) => {
      if (this.ws === ws) this.ws = null;
      if (!this.running) return;
      if (ev.code === CLOSE_UNAUTHENTICATED) {
        this.stop();
        notifyUnauthorized();
        return;
      }
      if (ev.code === CLOSE_FORBIDDEN_ORIGIN) {
        console.warn("live: /api/ws refused this origin (4403); live updates are off");
        this.stop();
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    this.setStatus("reconnecting");
    const base = Math.min(this.maxDelay, this.minDelay * 2 ** this.attempt);
    const delay = Math.round(base * (0.5 + Math.random() * 0.5));
    this.attempt += 1;
    this.clearTimer();
    this.timer = setTimeout(() => this.connect(), delay);
  }

  private readonly handleOnline = () => {
    if (this.running && !this.ws) {
      this.attempt = 0;
      this.connect();
    }
  };

  private dispatch(data: unknown): void {
    if (typeof data !== "string") return;
    let event: LiveEvent;
    try {
      const parsed = JSON.parse(data) as Partial<LiveEvent>;
      if (!parsed || typeof parsed.type !== "string") return;
      event = { type: parsed.type, payload: parsed.payload, at: parsed.at ?? new Date().toISOString() };
    } catch {
      return;
    }
    if (event.type === "ping" || event.type === "pong" || event.type === "hello") return;
    for (const key of [event.type, WILDCARD]) {
      const set = this.handlers.get(key);
      if (!set) continue;
      for (const handler of [...set]) {
        try {
          handler(event);
        } catch (err) {
          console.warn(`live: handler for "${event.type}" failed`, err);
        }
      }
    }
  }

  private setStatus(status: LiveStatus): void {
    if (this._status === status) return;
    this._status = status;
    for (const listener of [...this.statusListeners]) listener();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
