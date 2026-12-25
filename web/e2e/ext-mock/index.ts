// Integrations mock (sidebar badges, voice memo, e-mail, API tokens, webhooks, company AI suggestions)
// served by one more page.route handler on top of the base / CRM / WhatsApp mocks. Unknown paths fall back to the
// layer below. Each endpoint has a switch in ExtState so a test can make it answer 404 / 503 / slowly.

import type { Page, Route } from "@playwright/test";

import type { MockApi } from "../fixtures";

type Rec = Record<string, unknown>;

export interface ExtState {
  /** GET /api/today/badges; null → 404 (older API). */
  badges: { today: number; overdue: number; inbox_unread: number; needs_attention: number } | null;
  voice: "ok" | "unavailable" | "no-suggestion";
  /** null → GET /api/email/settings answers 404. */
  emailSettings: Rec | null;
  /** false → POST /api/email/send answers 503 email_not_configured. */
  emailConfigured: boolean;
  tokens: Rec[];
  webhooks: Rec[];
  /** AI suggestions for /api/ai/suggestions?company_id= (status pending). */
  suggestions: Rec[];
  sent: Rec[];
  nextId: number;
}

export function createExtState(): ExtState {
  const now = new Date().toISOString();
  return {
    badges: { today: 5, overdue: 2, inbox_unread: 3, needs_attention: 1 },
    voice: "ok",
    // Shapes of api/app/email/api.py (EmailSettingsOut): the stored password comes back masked.
    emailSettings: {
      configured: true,
      host: "smtp.example.com",
      port: 587,
      username: "sales@memar.example",
      password: "********",
      has_password: true,
      from_name: "عبدالله من معمار",
      from_email: "sales@memar.example",
      use_tls: true,
    },
    emailConfigured: true,
    // api/app/integrations/schemas.py: TokenOut, WebhookOut.
    tokens: [
      {
        id: "tok1",
        name: "نموذج الموقع",
        prefix: "sai_7f3a",
        scopes: ["read", "write"],
        is_active: true,
        expired: false,
        expires_at: null,
        last_used_at: null,
        created_at: now,
        created_by: "1",
        created_by_name: "عبدالله",
        token: null,
      },
    ],
    webhooks: [
      {
        id: "wh1",
        url: "https://hooks.example.com/crm",
        events: ["inbox.reply"],
        is_active: true,
        secret: null,
        secret_hint: "a1b2…",
        last_status: "200",
        last_delivered_at: now,
        failures: 0,
        pending: 0,
        failed: 0,
        created_at: now,
        created_by: "1",
      },
    ],
    suggestions: [],
    sent: [],
    nextId: 100,
  };
}

async function reply(route: Route, status: number, data?: unknown) {
  await route.fulfill({ status, contentType: "application/json", body: data === undefined ? "" : JSON.stringify(data) });
  return true;
}
const fail = (route: Route, status: number, code: string, message_ar: string, detail: unknown = null) =>
  reply(route, status, { error: { code, message_ar, detail } });

/** api/app/integrations/webhooks.check_url: credentials refused, link-local / metadata refused
 *  unless allowed, loopback / private / single-label hosts accepted and marked local. */
function urlPolicy(url: string, allowPrivate: boolean): { local: boolean; error?: string; message?: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { local: false, error: "invalid_url", message: "عنوان الويب هوك غير صالح" };
  }
  if (parsed.username || parsed.password) return { local: false, error: "url_credentials", message: "لا تضع اسم مستخدم أو كلمة مرور داخل عنوان الويب هوك" };
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const metadata = /^(169\.254\.|fd[0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(host);
  if (metadata && !allowPrivate) return { local: true, error: "url_not_allowed", message: "هذا العنوان داخلي محجوز" };
  const local = metadata || host === "localhost" || host === "::1" || (!host.includes(".") && !host.includes(":")) || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  return { local };
}

export async function installExt(page: Page, api: MockApi): Promise<ExtState> {
  const ext = createExtState();
  const id = (prefix: string) => `${prefix}${++ext.nextId}`;

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    if (!api.state.loggedIn || path === "/api/ws") return route.fallback();
    let raw = "";
    try {
      raw = req.postData() ?? "";
    } catch {
      raw = "";
    }
    let body: Rec = {};
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      body = parsed && typeof parsed === "object" ? (parsed as Rec) : {};
    } catch {
      body = {};
    }
    const record = () => api.state.calls.push({ method, path, search: url.searchParams, body: raw.startsWith("--") || raw.includes("Content-Disposition") ? raw : body });
    const m = (re: RegExp) => re.exec(path)?.slice(1) ?? null;

    // --- sidebar badges ---
    if (path === "/api/today/badges" && method === "GET") {
      record();
      return ext.badges ? reply(route, 200, ext.badges) : fail(route, 404, "not_found", "غير موجود");
    }

    // --- voice memo ---
    // api/app/voice/api.py: multipart `file` + company_id (+ contact_id, deal_id) → 201 the pending call_note
    // SuggestionOut (payload: transcript, summary, interaction, duration_s, attachment_id).
    if (path === "/api/voice/memo" && method === "POST") {
      record();
      if (ext.voice === "unavailable") return fail(route, 503, "voice_unavailable", "تفريغ الصوت غير متاح: النموذج غير محمّل على المعالج الرسومي");
      if (!/name="file"; filename=/.test(raw)) return fail(route, 422, "validation_error", "الملف الصوتي مطلوب");
      const suggestion = {
        id: id("s"),
        kind: "call_note",
        company_id: /name="company_id"\r?\n\r?\n([^\r\n]+)/.exec(raw)?.[1] ?? null,
        contact_id: null,
        conversation_id: null,
        job_id: id("j"),
        decision: "pending",
        final_text: null,
        decided_at: null,
        decided_by: null,
        created_at: new Date().toISOString(),
        payload: {
          source: "voice_memo",
          transcript: "تكلمت مع المهندس سالم، مهتم بالمنصة ويبي عرض توضيحي يوم الأحد.",
          language: "ar",
          duration_s: 14,
          interaction: { outcome: "مهتم ويطلب عرضاً توضيحياً", next_action: "إرسال موعد العرض يوم الأحد", contacts: [{ name: "م. سالم", role: "مدير المشاريع", phone: "+966505551234" }] },
          summary: "مكالمة قصيرة مع م. سالم: مهتم بالمنصة ويطلب عرضاً.",
          text: "مكالمة قصيرة مع م. سالم: مهتم بالمنصة ويطلب عرضاً.",
          attachment_id: id("a"),
        },
      };
      if (ext.voice === "ok") ext.suggestions.push(suggestion);
      return reply(route, 201, suggestion);
    }

    // --- AI suggestions of a company (CRM fixture has none) ---
    if (path === "/api/ai/suggestions" && method === "GET" && url.searchParams.get("company_id")) {
      record();
      const company = url.searchParams.get("company_id");
      const items = ext.suggestions.filter((s) => s.company_id === company && s.decision === "pending");
      return reply(route, 200, { items, total: items.length });
    }
    const decide = m(/^\/api\/ai\/suggestions\/([^/]+)\/(accept|reject)$/);
    if (decide && method === "POST") {
      const s = ext.suggestions.find((x) => x.id === decide[0]);
      if (!s) return route.fallback();
      record();
      s.decision = decide[1] === "accept" ? "accepted" : "rejected";
      return reply(route, 200, { suggestion: s, applied: decide[1] === "accept" ? ["activity"] : [], messages_ar: decide[1] === "accept" ? ["سُجلت المكالمة في الخط الزمني"] : [] });
    }

    // --- e-mail ---
    if (path === "/api/email/settings") {
      record();
      if (!ext.emailSettings) return fail(route, 404, "not_found", "غير موجود");
      if (method === "GET") return reply(route, 200, ext.emailSettings);
      if (method === "PUT") {
        if (!body.host || !body.from_email) return fail(route, 422, "validation_error", "البيانات المدخلة غير صالحة");
        const { password, ...rest } = body;
        const keep = password === null || password === undefined || password === "********";
        const hasPassword = keep ? ext.emailSettings.has_password === true : Boolean(password);
        ext.emailSettings = { ...ext.emailSettings, ...rest, configured: true, has_password: hasPassword, password: hasPassword ? "********" : null };
        return reply(route, 200, ext.emailSettings);
      }
    }
    if (path === "/api/email/test" && method === "POST") {
      record();
      return ext.emailConfigured ? reply(route, 200, { sent: true, to: api.state.user.email }) : fail(route, 503, "email_not_configured", "لم تُضبط إعدادات البريد بعد");
    }
    if (path === "/api/email/draft" && method === "POST") {
      record();
      const output = {
        subject: "متابعة: منصة معمار لإدارة التسليمات",
        body_text: "السلام عليكم م. محمد،\n\nشكراً على وقتك اليوم. أرفقت لك ملخص المنصة.\n\nتحياتي،\nعبدالله",
        body_markdown: "",
        cited_fact: "",
      };
      const suggestion = { id: id("s"), kind: "email", company_id: body.company_id, contact_id: body.contact_id ?? null, decision: "pending", payload: output, created_at: new Date().toISOString() };
      return reply(route, 200, { job: { id: id("j"), kind: "email_draft", latency_ms: 900 }, output, flags: [], suggestions: [suggestion] });
    }
    if (path === "/api/email/send" && method === "POST") {
      record();
      if (!ext.emailConfigured) return fail(route, 503, "email_not_configured", "لم تُضبط إعدادات البريد بعد");
      ext.sent.push(body);
      return reply(route, 200, { sent: true, to: body.to_email, message_id: "<m1@salesai>", activity_id: id("act") });
    }
    if (path === "/api/email/mailto" && method === "GET") {
      record();
      const q = new URLSearchParams({ subject: url.searchParams.get("subject") ?? "", body: url.searchParams.get("body") ?? "" });
      return reply(route, 200, { url: `mailto:${url.searchParams.get("to") ?? ""}?${q.toString().replace(/\+/g, "%20")}`, to: url.searchParams.get("to") });
    }

    // --- API tokens ---
    if (path === "/api/tokens") {
      record();
      if (method === "GET") return reply(route, 200, ext.tokens);
      if (method === "POST") {
        // api/app/integrations/tokens.py: default «intake»; write needs confirm_write and is stored
        // as ["read", "write"].
        const asked = Array.isArray(body.scopes) ? (body.scopes as string[]) : ["intake"];
        if (asked.includes("write") && body.confirm_write !== true)
          return fail(route, 422, "confirm_write_required", "مفتاح الكتابة يستطيع تعديل البيانات؛ أكّد ذلك (confirm_write) أو اختر مفتاح استقبال الطلبات");
        const scopes = asked.includes("write") ? ["read", "write"] : ["intake", "read"].filter((s) => asked.includes(s));
        const token = `sai_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 12)}`;
        const row = {
          id: id("tok"),
          name: body.name,
          prefix: token.slice(0, 8),
          scopes: scopes.length ? scopes : ["intake"],
          is_active: true,
          expired: false,
          expires_at: body.expires_at ?? null,
          last_used_at: null,
          created_at: new Date().toISOString(),
          created_by: api.state.user.id,
          created_by_name: api.state.user.name,
          token: null,
        };
        ext.tokens.push(row);
        return reply(route, 201, { ...row, token });
      }
    }
    const token = m(/^\/api\/tokens\/([^/]+)$/);
    if (token && method === "DELETE") {
      record();
      const t = ext.tokens.find((x) => x.id === token[0]);
      if (!t) return fail(route, 404, "not_found", "الرمز غير موجود");
      ext.tokens = ext.tokens.filter((x) => x !== t);
      return route.fulfill({ status: 204 });
    }

    // --- webhooks ---
    if (path === "/api/webhooks/events" && method === "GET") {
      record();
      return reply(route, 200, [
        { event: "inbox.reply", label_ar: "رد جديد في صندوق الوارد" },
        { event: "inbox.opt_out", label_ar: "طلب إلغاء اشتراك" },
        { event: "deal.won", label_ar: "صفقة مكسوبة" },
        { event: "deal.lost", label_ar: "صفقة مفقودة" },
        { event: "campaign.completed", label_ar: "اكتمال حملة" },
        { event: "contact.created", label_ar: "جهة اتصال جديدة" },
      ]);
    }
    if (path === "/api/webhooks") {
      record();
      if (method === "GET") return reply(route, 200, ext.webhooks);
      if (method === "POST") {
        if (typeof body.url !== "string" || !/^https?:\/\//.test(body.url)) return fail(route, 422, "validation_error", "العنوان غير صالح");
        const policy = urlPolicy(body.url, body.allow_private === true);
        if (policy.error) return fail(route, 422, policy.error, policy.message ?? "");
        const secret = typeof body.secret === "string" ? body.secret : `whsec${Math.random().toString(16).slice(2, 14)}${Math.random().toString(16).slice(2, 14)}`;
        const { secret: _given, ...rest } = body;
        const row = { id: id("wh"), ...rest, allow_private: body.allow_private === true, is_local: policy.local, secret: null, secret_hint: `${secret.slice(0, 4)}…`, last_status: null, last_delivered_at: null, failures: 0, pending: 0, failed: 0, created_at: new Date().toISOString(), created_by: "1" };
        ext.webhooks.push(row);
        return reply(route, 201, { ...row, secret });
      }
    }
    const hook = m(/^\/api\/webhooks\/([^/]+)(\/test)?$/);
    if (hook) {
      const w = ext.webhooks.find((x) => x.id === hook[0]);
      if (!w) return route.fallback();
      record();
      if (hook[1] && method === "POST") {
        w.last_status = "200";
        w.last_delivered_at = new Date().toISOString();
        return reply(route, 200, { delivered: true, response_code: 200, error: null, delivery_id: id("d") });
      }
      if (method === "PATCH") {
        const { rotate_secret: rotate, ...rest } = body;
        const policy = urlPolicy(String(rest.url ?? w.url), rest.allow_private === undefined ? w.allow_private === true : rest.allow_private === true);
        if (policy.error) return fail(route, 422, policy.error, policy.message ?? "");
        Object.assign(w, rest, { is_local: policy.local });
        const secret = rotate === true ? `whsec${Math.random().toString(16).slice(2, 14)}${Math.random().toString(16).slice(2, 14)}` : null;
        if (secret) w.secret_hint = `${secret.slice(0, 4)}…`;
        return reply(route, 200, { ...w, secret });
      }
      if (method === "DELETE") {
        ext.webhooks = ext.webhooks.filter((x) => x !== w);
        return route.fulfill({ status: 204 });
      }
    }

    return route.fallback();
  });

  return ext;
}
