// Test fixtures: an in-memory fake of the API contract served through page.route('**/api/**'), a fake
// WebSocket for /api/ws (page.routeWebSocket), and a guard that fails a test on any console error or uncaught
// exception (expected HTTP 401/404 "Failed to load resource" lines are ignored).
//
// Navigation (every spec; ESLint enforces it in e2e/*.spec.ts): a full page load of a signed-in screen goes through
// gotoReady / reloadReady, which wait until the app shell marks itself ready (AppShell: data-testid="app-shell",
// data-ready="true" once /api/auth/me and the first /api/health answer are in). The bootstrap chain (auth status →
// me → lazy route → shell → health) is asynchronous and takes seconds on a loaded machine, so asserting on shell
// elements right after page.goto raced it. Signed-out pages (login, setup, redirects) use gotoPublic / reloadPublic.

import { test as base, expect, type Page, type WebSocketRoute } from "@playwright/test";

// Ids are strings, as in the API (api/openapi.json).
export interface User {
  id: string;
  name: string;
  email: string;
  role: "admin" | "operator";
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface Shift {
  id: string;
  user_id: string;
  user_name: string;
  started_at: string;
  ended_at: string | null;
  handover_note: string | null;
  ai_summary_json: unknown;
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface Call {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
}

export interface MockState {
  needsBootstrap: boolean;
  loggedIn: boolean;
  password: string;
  user: User;
  users: User[];
  shift: Shift | null;
  shifts: Shift[];
  nextShiftId: number;
  settings: Record<string, unknown>;
  notifications: Notification[];
  today: Record<string, number> | null; // null → 404 (endpoint not built yet)
  search: { companies: unknown[]; contacts: unknown[]; messages: unknown[] };
  health: Record<string, unknown>;
  calls: Call[];
}

const iso = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

export const ADMIN: User = {
  id: "1",
  name: "عبدالله",
  email: "admin@example.com",
  role: "admin",
  is_active: true,
  last_login_at: iso(60),
  created_at: "2026-10-01T08:00:00Z",
};

export function defaultState(): MockState {
  return {
    needsBootstrap: false,
    loggedIn: false,
    password: "correct-horse",
    user: { ...ADMIN },
    users: [
      { ...ADMIN },
      {
        id: "2",
        name: "سارة",
        email: "sara@example.com",
        role: "operator",
        is_active: true,
        last_login_at: null,
        created_at: "2026-10-02T08:00:00Z",
      },
    ],
    shift: null,
    shifts: [
      {
        id: "5",
        user_id: "2",
        user_name: "سارة",
        started_at: iso(60 * 20),
        ended_at: iso(60 * 12),
        handover_note: "ردّت شركة ريحان وتنتظر عرض السعر غداً",
        ai_summary_json: null,
      },
    ],
    nextShiftId: 7,
    settings: {
      business_hours: { days: [0, 1, 2, 3, 4], start: "09:30", end: "16:30", timezone: "Asia/Riyadh" },
      sending_policy: {
        warmup: [
          { days: 7, cap: 15 },
          { days: 7, cap: 30 },
        ],
        steady_cap: 50,
        min_gap_seconds: 90,
        jitter_pct: 40,
        typing_min_s: 3,
        typing_max_s: 8,
        no_links_first: true,
        dedupe_days: 14,
        followup_after_read_days: 3,
        followup_after_send_days: 5,
        consecutive_failures_pause: 3,
        kill_switch: false,
      },
      opt_out_keywords: ["توقف", "stop"],
      ai: { model: "crm-assistant", temperature_drafts: 0.7, temperature_structured: 0.2, think_on_triage: false, enabled: true },
      brand: { company: "معمار", sender_name: "عبدالله", signature: "فريق معمار" },
      lan_enabled: false,
    },
    notifications: [],
    today: null,
    search: {
      companies: [{ id: "42", name: "شركة ريحان العقارية", city: "الرياض", audit_class: "A1", is_archived: false }],
      contacts: [{ id: "9", full_name: "محمد العتيبي", company_id: "42", company_name: "شركة ريحان العقارية", role: "مدير المشاريع" }],
      messages: [{ id: "300", conversation_id: "77", snippet: "شكراً، أرسلوا <mark>ريحان</mark> العرض", occurred_at: iso(90) }],
    },
    health: {
      status: "ok",
      version: "0.1.0",
      time: iso(),
      db: { ok: true },
      components: {
        ollama: { status: "ok", loaded: true, on_gpu: true, model: "crm-assistant" },
        gateway: { status: "ok", accounts: [{ id: 1, label: "WA-1", state: "connected", phone: "+966500000001", sends_today: 4, daily_cap: 15 }] },
      },
    },
    calls: [],
  };
}

/** The fake /api/ws of a page: the socket the current document opened (null until it connects). */
interface LiveChannel {
  socket: WebSocketRoute | null;
}
const LIVE = new WeakMap<Page, LiveChannel>();

function apiError(status: number, code: string, message_ar: string) {
  return { status, body: { error: { code, message_ar, detail: null } } };
}

export interface MockApi {
  state: MockState;
  /** Calls recorded so far, optionally filtered by method and path. */
  callsTo: (method: string, path: string | RegExp) => Call[];
  /** Pushes a live event through the fake /api/ws socket (waits for the app to connect). */
  sendLive: (type: string, payload: unknown) => Promise<void>;
}

export async function installMockApi(page: Page, state: MockState): Promise<MockApi> {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    state.calls.push({ method, path, search: url.searchParams, body });

    const reply = (status: number, data?: unknown) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: data === undefined ? "" : JSON.stringify(data),
      });
    const fail = ({ status, body: b }: { status: number; body: unknown }) => reply(status, b);
    const b = (body ?? {}) as Record<string, unknown>;

    // --- public ---
    if (path === "/api/health") return reply(200, state.health);
    if (path === "/api/auth/status") return reply(200, { needs_bootstrap: state.needsBootstrap });
    if (path === "/api/auth/bootstrap" && method === "POST") {
      state.needsBootstrap = false;
      state.user = { ...state.user, name: String(b.name), email: String(b.email) };
      state.password = String(b.password);
      state.loggedIn = true;
      return reply(201, { user: state.user });
    }
    if (path === "/api/auth/login" && method === "POST") {
      if (b.password !== state.password) {
        return fail(apiError(401, "invalid_credentials", "البريد الإلكتروني أو كلمة المرور غير صحيحة"));
      }
      state.loggedIn = true;
      return reply(200, { user: state.user });
    }
    if (path === "/api/auth/logout" && method === "POST") {
      state.loggedIn = false;
      return route.fulfill({ status: 204 });
    }

    // --- authenticated ---
    if (!state.loggedIn) return fail(apiError(401, "unauthorized", "يلزم تسجيل الدخول"));

    if (path === "/api/auth/me") return reply(200, { user: state.user, active_shift: state.shift });

    if (path === "/api/shifts/current") return reply(200, { shift: state.shift });
    if (path === "/api/shifts/start" && method === "POST") {
      state.shift = {
        id: String(state.nextShiftId++),
        user_id: state.user.id,
        user_name: state.user.name,
        started_at: iso(),
        ended_at: null,
        handover_note: null,
        ai_summary_json: null,
      };
      return reply(200, state.shift);
    }
    const endMatch = /^\/api\/shifts\/([^/]+)\/end$/.exec(path);
    if (endMatch && method === "POST") {
      if (!state.shift || state.shift.id !== endMatch[1]) {
        return fail(apiError(409, "no_active_shift", "لا توجد وردية نشطة"));
      }
      const ended = { ...state.shift, ended_at: iso(), handover_note: typeof b.handover_note === "string" ? b.handover_note : "" };
      state.shifts.unshift(ended);
      state.shift = null;
      return reply(200, ended);
    }
    if (path === "/api/shifts" && method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      return reply(200, state.shifts.slice(0, limit)); // bare array, as the API
    }

    if (path === "/api/users" && method === "GET") return reply(200, state.users); // bare array, as the API
    if (path === "/api/users" && method === "POST") {
      const user: User = {
        id: String(Math.max(...state.users.map((u) => Number(u.id))) + 1),
        name: String(b.name),
        email: String(b.email),
        role: b.role === "admin" ? "admin" : "operator",
        is_active: true,
        last_login_at: null,
        created_at: iso(),
      };
      state.users.push(user);
      return reply(201, { user });
    }
    const userMatch = /^\/api\/users\/([^/]+)$/.exec(path);
    if (userMatch && method === "PATCH") {
      const u = state.users.find((x) => x.id === userMatch[1]);
      if (!u) return fail(apiError(404, "not_found", "المستخدم غير موجود"));
      const { password: _pw, ...changes } = b;
      Object.assign(u, changes);
      return reply(200, { user: u });
    }

    if (path === "/api/settings" && method === "GET") return reply(200, state.settings);
    const settingMatch = /^\/api\/settings\/([a-z_]+)$/.exec(path);
    if (settingMatch && method === "PUT") {
      state.settings[settingMatch[1]] = b.value;
      return reply(200, { key: settingMatch[1], value: b.value });
    }

    if (path === "/api/notifications" && method === "GET") {
      const unread = state.notifications.filter((n) => !n.read_at);
      return reply(200, { items: unread, total: unread.length, page: 1, page_size: 50, unread_count: unread.length });
    }
    if (path === "/api/notifications/read-all" && method === "POST") {
      state.notifications.forEach((n) => (n.read_at = iso()));
      return route.fulfill({ status: 204 });
    }
    const readMatch = /^\/api\/notifications\/([^/]+)\/read$/.exec(path);
    if (readMatch && method === "POST") {
      const n = state.notifications.find((x) => x.id === readMatch[1]);
      if (n) n.read_at = iso();
      return route.fulfill({ status: 204 });
    }

    if (path === "/api/search") return reply(200, url.searchParams.get("q") ? state.search : { companies: [], contacts: [], messages: [] });

    if (path === "/api/today") {
      return state.today ? reply(200, { kpis: state.today }) : fail(apiError(404, "not_found", "غير موجود"));
    }

    return fail(apiError(404, "not_found", "غير موجود"));
  });

  const live: LiveChannel = { socket: null };
  LIVE.set(page, live);
  await page.routeWebSocket(/\/api\/ws$/, (ws) => {
    live.socket = ws; // never connected to a server: the test drives it
    // Also fires when the document goes away (navigation, reload). Completing the close keeps Playwright's default.
    ws.onClose((code, reason) => {
      if (live.socket === ws) live.socket = null;
      void ws.close({ code, reason });
    });
  });

  return {
    state,
    callsTo: (method, path) =>
      state.calls.filter((c) => c.method === method && (typeof path === "string" ? c.path === path : path.test(c.path))),
    sendLive: async (type, payload) => {
      // The socket of the current document: gotoReady / reloadReady forget the previous one before navigating, and
      // the app's LiveProvider opens its socket after the components of that commit subscribed (child effects first).
      await expect.poll(() => live.socket !== null, { message: "app did not open /api/ws" }).toBe(true);
      live.socket?.send(JSON.stringify({ type, payload, at: iso() }));
    },
  };
}

export const test = base.extend<{ api: MockApi; consoleGuard: void }>({
  api: async ({ page }, use) => {
    await use(await installMockApi(page, defaultState()));
  },
  consoleGuard: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("Failed to load resource")) errors.push(msg.text());
      });
      page.on("pageerror", (err) => {
        // serviceWorkers: "block" (playwright.config.ts) is implemented with a script Playwright injects into every
        // frame; in the script-less sandboxed quote preview frame that script itself throws. Not the app's error.
        if (/Service worker is disabled because the context is sandboxed/.test(err.message)) return;
        errors.push(`pageerror: ${err.message}`);
      });
      await use();
      expect(errors, "console errors / uncaught exceptions").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** The suites run against the React development build (`npm run test:e2e:react-dev`, playwright.config.ts): React's
 *  StrictMode mounts every component twice there, so a request made on mount can be made twice. */
export const REACT_DEV = process.env.E2E_REACT_DEV === "1";

/** Budget for the app's bootstrap after a full page load (auth status → me → lazy route → shell → health). */
export const SHELL_READY_TIMEOUT = 30_000;

/**
 * Waits until the authenticated shell is mounted and its initial queries settled (data-ready="true" on the shell
 * root, see AppShell). Use after anything that lands on a signed-in screen with a full page load.
 */
export async function waitForShell(page: Page) {
  await expect(page.getByTestId("app-shell"), "app shell ready (signed in? /api/auth/me and /api/health answered?)").toHaveAttribute(
    "data-ready",
    "true",
    { timeout: SHELL_READY_TIMEOUT },
  );
}

/** Forgets the fake WebSocket of the current document: the next document opens its own (see sendLive). */
function forgetLiveSocket(page: Page) {
  const live = LIVE.get(page);
  if (live) live.socket = null;
}

// Socket-resource errors Windows raises for the browser's connection to the local `vite preview` server when the
// machine is short of memory (WSAENOBUFS → net::ERR_NO_BUFFER_SPACE). The request never reached the server and no
// app code ran for that document, so the navigation (and only the navigation) is sent again; the retry is recorded
// as a test annotation and printed. Assertion failures are never retried (retries: 0 in playwright.config.ts).
const OS_SOCKET_ERROR = /net::ERR_(NO_BUFFER_SPACE|INSUFFICIENT_RESOURCES)\b/;

async function navigate(page: Page, go: () => Promise<unknown>) {
  forgetLiveSocket(page);
  for (let attempt = 1; ; attempt++) {
    try {
      await go();
      return;
    } catch (err) {
      const first = (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
      if (attempt >= 3 || !OS_SOCKET_ERROR.test(first)) throw err;
      base.info().annotations.push({ type: "navigation retried (OS socket error)", description: first });
      console.warn(`[e2e] ${base.info().title}: navigation sent again after an OS socket error: ${first}`);
    }
  }
}

/** Opens a signed-in screen and waits for the shell to be ready. */
export async function gotoReady(page: Page, path: string) {
  await navigate(page, () => page.goto(path));
  await waitForShell(page);
}

/** Reloads a signed-in screen and waits for the shell to be ready. */
export async function reloadReady(page: Page) {
  await navigate(page, () => page.reload());
  await waitForShell(page);
}

/** Opens a page that renders without the shell (login, setup, or a signed-out visit that redirects there). */
export async function gotoPublic(page: Page, path: string) {
  await navigate(page, () => page.goto(path));
}

/** Reloads a page that renders without the shell. */
export async function reloadPublic(page: Page) {
  await navigate(page, () => page.reload());
}

/**
 * Signs in through the login form (the mock accepts the default password). Unless `ready` is false (a sign-in that
 * is expected to fail), waits for the shell of the screen the app lands on.
 */
export async function signIn(page: Page, api: MockApi, path = "/login", { ready = true }: { ready?: boolean } = {}) {
  await gotoPublic(page, path);
  await page.getByLabel("البريد الإلكتروني").fill(api.state.user.email);
  await page.getByLabel("كلمة المرور").fill(api.state.password);
  await page.getByRole("button", { name: "دخول" }).click();
  if (ready) await waitForShell(page);
}
