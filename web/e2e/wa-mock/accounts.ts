// WhatsApp accounts (QR / pairing flow) and the blocklist.

import { nextId, nowIso, paginate, sortItems, str, type Handler, type Rec } from "./core";
import { account } from "./state";

/** 1×1 PNG: stands in for the QR image (the real one is a PNG data URL from the gateway). */
export const FAKE_QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const handleAccounts: Handler = async (ctx) => {
  const { wa, method, body, api } = ctx;
  const isAdmin = api.state.user.role === "admin";

  if (ctx.path === "/api/wa/accounts" && method === "GET") return ctx.reply(200, wa.accounts);
  if (ctx.path === "/api/wa/accounts" && method === "POST") {
    if (!isAdmin) return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
    if (!str(body.label).trim()) return ctx.fail(422, "validation_error", "الاسم مطلوب");
    const a = account(nextId("wa"), str(body.label), "disconnected", null, {
      daily_cap: body.daily_cap ?? null,
      warmup_started_on: body.warmup_started_on ?? new Date().toISOString().slice(0, 10),
      is_default: Boolean(body.is_default),
      created_at: nowIso(),
    });
    wa.accounts.push(a);
    return ctx.reply(201, a);
  }

  const action = ctx.match(/^\/api\/wa\/accounts\/([^/]+)\/(connect|qr|pair|logout|disconnect|status)$/);
  if (action) {
    const a = wa.accounts.find((x) => x.id === action[0]);
    if (!a) return ctx.fail(404, "wa_account_not_found", "حساب واتساب غير موجود");
    const what = action[1];
    if (what === "connect" && method === "POST") {
      a.status = "qr";
      wa.qr[str(a.id)] = { qr: FAKE_QR, expires_at: new Date(Date.now() + 60_000).toISOString(), pairing_code: null };
      return ctx.reply(200, { status: "qr", pairing_code: null });
    }
    if (what === "qr" && method === "GET") return ctx.reply(200, wa.qr[str(a.id)] ?? { qr: null, expires_at: null, pairing_code: null });
    if (what === "pair" && method === "POST") {
      if (!str(body.phone).trim()) return ctx.fail(422, "validation_error", "أدخل رقم الجوال");
      a.status = "qr";
      return ctx.reply(200, { code: "FAKE-2026" });
    }
    if (what === "logout" && method === "POST") {
      a.status = "logged_out";
      a.phone_e164 = null;
      return ctx.reply(200, a);
    }
    if (what === "disconnect" && method === "POST") {
      a.status = "disconnected";
      return ctx.reply(200, a);
    }
    if (what === "status" && method === "GET") return ctx.reply(200, { account: a, reachable: true, live: { status: a.status } });
  }

  const one = ctx.match(/^\/api\/wa\/accounts\/([^/]+)$/);
  if (one) {
    const a = wa.accounts.find((x) => x.id === one[0]);
    if (!a) return ctx.fail(404, "wa_account_not_found", "حساب واتساب غير موجود");
    if (method === "GET") return ctx.reply(200, a);
    if (method === "PATCH") {
      if (!isAdmin) return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
      if (body.is_default === true) for (const x of wa.accounts) x.is_default = false;
      Object.assign(a, body, { updated_at: nowIso() });
      return ctx.reply(200, a);
    }
    if (method === "DELETE") {
      if (!["disconnected", "logged_out"].includes(str(a.status))) return ctx.fail(409, "wa_account_busy", "افصل الحساب قبل حذفه");
      wa.accounts = wa.accounts.filter((x) => x !== a);
      return ctx.reply(204);
    }
  }

  // --- blocklist ---
  if (ctx.path === "/api/blocklist" && method === "GET") {
    let items: Rec[] = wa.blocklist;
    const q = ctx.q("q");
    if (q) items = items.filter((b) => str(b.value_e164).includes(q) || str(b.reason).includes(q) || str(b.wa_jid).includes(q));
    const source = ctx.q("source");
    if (source) items = items.filter((b) => b.source === source);
    return ctx.reply(200, paginate(ctx, sortItems(items, ctx.q("sort") ?? "-created_at")));
  }
  if (ctx.path === "/api/blocklist" && method === "POST") {
    const value = str(body.value).trim();
    if (!value) return ctx.fail(422, "validation_error", "أدخل رقماً");
    const digits = value.replace(/\D/g, "");
    const e164 = digits.startsWith("966") ? `+${digits}` : digits.startsWith("05") ? `+966${digits.slice(1)}` : `+${digits}`;
    if (wa.blocklist.some((b) => b.value_e164 === e164)) return ctx.fail(409, "already_blocked", "الرقم موجود في قائمة المنع");
    const entry = { id: nextId("b"), value_e164: e164, wa_jid: null, reason: body.reason ?? null, source: "manual", created_by: api.state.user.id, created_at: nowIso() };
    wa.blocklist.unshift(entry);
    return ctx.reply(201, entry);
  }
  const block = ctx.match(/^\/api\/blocklist\/([^/]+)$/);
  if (block && method === "DELETE") {
    if (!isAdmin) return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
    wa.blocklist = wa.blocklist.filter((b) => b.id !== block[0]);
    return ctx.reply(204);
  }
  return false;
};
