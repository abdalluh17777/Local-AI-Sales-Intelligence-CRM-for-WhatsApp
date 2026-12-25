// AI mock: suggestions (list/accept/reject), proofread, triage, thread summary, objection answer, template variants,
// status and jobs. `wa.ai` switches every job to 503 model_unavailable or 409 ai_disabled.

import { nextId, nowIso, str, type Ctx, type Handler, type Rec } from "./core";
import { suggestion } from "./state";

export function job(kind: string, latency = 1800): Rec {
  return {
    id: nextId("j"),
    kind,
    status: "done",
    prompt_version: `${kind}@1/s1`,
    model: "crm-assistant",
    latency_ms: latency,
    tokens_in: 900,
    tokens_out: 120,
    error: null,
    created_at: nowIso(),
    created_by: "1",
  };
}

/** Mock proofread: a few fixed corrections, word diff like app.ai.validation.word_diff. */
export const CORRECTIONS: [string, string, string][] = [
  ["الاسعار", "الأسعار", "همزة القطع"],
  ["انشاء", "إنشاء", "همزة القطع"],
  ["اذا", "إذا", "همزة القطع"],
];

export function proofreadOutput(text: string): Rec {
  let corrected = text;
  const changes: Rec[] = [];
  for (const [from, to, reason] of CORRECTIONS) {
    if (corrected.includes(from)) {
      corrected = corrected.split(from).join(to);
      changes.push({ from, to, reason });
    }
  }
  const a = text.split(/(\s+)/);
  const b = corrected.split(/(\s+)/);
  const diff: Rec[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? "";
    const y = b[i] ?? "";
    diff.push(x === y ? { op: "equal", from: x, to: y } : { op: "replace", from: x, to: y });
  }
  return {
    corrected_text: corrected,
    changes,
    tone_flags: [],
    structure_ok: true,
    flags: [],
    diff,
    changed: corrected !== text,
  };
}

function guard(ctx: Ctx): Promise<true> | null {
  if (ctx.wa.ai === "unavailable") return ctx.fail(503, "model_unavailable", "النموذج لا يستجيب الآن، أعد المحاولة بعد قليل");
  if (ctx.wa.ai === "disabled") return ctx.fail(409, "ai_disabled", "ميزات الذكاء الاصطناعي معطلة من الإعدادات");
  return null;
}

export const handleAi: Handler = async (ctx) => {
  const { wa, method, body } = ctx;
  if (!ctx.path.startsWith("/api/ai/")) return false;

  if (ctx.path === "/api/ai/status" && method === "GET") return ctx.reply(200, wa.aiStatus);
  if (ctx.path === "/api/ai/jobs" && method === "GET") {
    if (ctx.api.state.user.role !== "admin") return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
    return ctx.reply(200, wa.aiJobs);
  }

  if (ctx.path === "/api/ai/suggestions" && method === "GET") {
    let items = wa.suggestions;
    const conv = ctx.q("conversation_id");
    if (conv) items = items.filter((s) => s.conversation_id === conv);
    const status = ctx.qa("status");
    if (status.length) items = items.filter((s) => status.includes(str(s.decision)));
    const kind = ctx.qa("kind");
    if (kind.length) items = items.filter((s) => kind.includes(str(s.kind)));
    return ctx.reply(200, { items, total: items.length });
  }
  const decide = ctx.match(/^\/api\/ai\/suggestions\/([^/]+)\/(accept|reject)$/);
  if (decide && method === "POST") {
    const s = wa.suggestions.find((x) => x.id === decide[0]);
    if (!s) return ctx.fail(404, "not_found", "الاقتراح غير موجود");
    if (s.decision !== "pending") return ctx.fail(409, "already_decided", "تم البت في هذا الاقتراح مسبقاً");
    const messages: string[] = [];
    const applied: Rec = {};
    if (decide[1] === "reject") {
      s.decision = "rejected";
      messages.push("رُفض الاقتراح");
    } else {
      const payload = s.payload as Rec;
      const finalText = body.final_text as string | undefined;
      s.decision = finalText && finalText !== payload.text ? "edited" : "accepted";
      s.final_text = finalText ?? payload.text ?? null;
      if (s.kind === "contact") {
        const nc = payload.new_contact as Rec;
        const contact = { id: nextId("ct"), company_id: s.company_id, full_name: nc.name, role: nc.role, is_decision_maker: false, channels: [] };
        wa.contacts.push(contact);
        applied.new_contact = contact.id;
        messages.push(`أُضيفت جهة الاتصال «${str(nc.name)}»`);
      }
      if (s.kind === "update") {
        const apply = (body.apply ?? {}) as Rec;
        for (const k of Object.keys(apply)) if (apply[k]) applied[k] = true;
        if (Object.keys(apply).length === 0) applied.all = true;
        messages.push("طُبّقت التحديثات المقترحة");
      }
    }
    s.decided_by = ctx.api.state.user.id;
    s.decided_at = nowIso();
    return ctx.reply(200, { suggestion: s, applied, messages_ar: messages });
  }

  const blocked = guard(ctx);
  if (blocked && method === "POST") return blocked;

  if (ctx.path === "/api/ai/proofread" && method === "POST") {
    const output = proofreadOutput(str(body.text));
    return ctx.reply(200, { job: job("proofread", 2100), output, flags: [], suggestions: [] });
  }
  if (ctx.path === "/api/ai/triage" && method === "POST") {
    const conv = wa.conversations.find((c) => c.id === body.conversation_id);
    if (!conv) return ctx.fail(404, "not_found", "المحادثة غير موجودة");
    conv.intent = "wants_demo";
    const s = suggestion(nextId("s"), "reply", { source: "reply_triage", intent: "wants_demo", label: "تحديد موعد", text: "يسعدنا ذلك، متى يناسبكم العرض التوضيحي؟", flags: [] }, {
      conversation_id: conv.id,
      company_id: conv.company_id,
      contact_id: conv.contact_id,
    });
    wa.suggestions.push(s);
    return ctx.reply(200, {
      job: job("reply_triage", 9800),
      output: { intent: "wants_demo", intent_ar: "يريد عرضاً توضيحياً", interest_score: 78, summary: "يطلب العميل عرضاً توضيحياً", suggested_replies: [] },
      flags: [],
      suggestions: [s],
    });
  }
  if (ctx.path === "/api/ai/thread-summary" && method === "POST") {
    const conv = wa.conversations.find((c) => c.id === body.conversation_id);
    if (!conv) return ctx.fail(404, "not_found", "المحادثة غير موجودة");
    const summary = "تواصلنا مع م. محمد عبر حملة الرياض، وأبدى اهتمامه وطلب التفاصيل والأسعار.";
    conv.ai_summary = summary;
    return ctx.reply(200, {
      job: job("thread_summary", 4200),
      output: { summary, open_questions: ["ما عدد الوحدات في المشروع؟"], next_step: "إرسال العرض وتحديد موعد عرض توضيحي", flags: [] },
      flags: [],
      suggestions: [],
    });
  }
  if (ctx.path === "/api/ai/objection" && method === "POST") {
    return ctx.reply(200, {
      job: job("objection_answer", 6100),
      output: {
        answer: "نعم، المنصة تعمل عبر المتصفح ولها تطبيق جوال للمهندسين في الموقع.",
        cited_facts: [
          { text: "تطبيق جوال للمهندسين في الموقع", supported: true },
          { text: "تكامل مع أنظمة المحاسبة", supported: false },
        ],
        needs_team: false,
        flags: [],
      },
      flags: [],
      suggestions: [],
    });
  }
  if (ctx.path === "/api/ai/template-variants" && method === "POST") {
    const t = body.template_id ? wa.templates.find((x) => x.id === body.template_id) : null;
    const src = str(body.body ?? t?.body ?? "");
    return ctx.reply(200, {
      job: job("template_variants", 7000),
      output: {
        variants: ["A", "B", "C"].map((label, i) => ({ label, body: `${src} (${i + 1})`, note: `نسخة ${label} أقصر`, lost_placeholders: [], flags: [] })),
        flags: [],
      },
      flags: [],
      suggestions: [],
    });
  }
  return false;
};
