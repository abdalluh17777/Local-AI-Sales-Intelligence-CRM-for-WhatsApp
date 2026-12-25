// Sequences mock (owned by the sequences screens): sequences, steps, enroll, enrollments — shapes and rules as in
// api/app/campaigns/sequences.py (GET /api/sequences is a bare array; enroll picks a mobile channel per company and
// skips not_found / no_mobile / opted_out / already_enrolled; deleting with active enrollments → 409 sequence_in_use).

import { isoAt, nextId, nowIso, paginate, str, waUsable, type Ctx, type Handler, type Rec } from "./core";

export interface SequencesState {
  sequences: Rec[];
  enrollments: Rec[];
}

const OPEN = ["active", "paused"];

function step(id: string, order: number, delayDays: number, relativeTo: string, templateId: string, templateName: string): Rec {
  return {
    id,
    step_order: order,
    delay_days: delayDays,
    relative_to: relativeTo,
    delay_rule: relativeTo === "read" ? "days_after_read" : "days_after_send",
    template_id: templateId,
    template_name: templateName,
    stop_on_reply: true,
  };
}

function enrollment(id: string, sequenceId: string, company: [string, string], contact: [string, string] | null, extra: Rec): Rec {
  return {
    id,
    sequence_id: sequenceId,
    company_id: company[0],
    company_name: company[1],
    contact_id: contact?.[0] ?? null,
    contact_name: contact?.[1] ?? null,
    contact_channel_id: contact ? `ch${contact[0]}` : null,
    current_step: 0,
    state: "active",
    stop_reason: null,
    next_run_at: null,
    created_at: isoAt(-60 * 24 * 2),
    updated_at: isoAt(-60 * 24),
    ...extra,
  };
}

export function createSequencesState(): SequencesState {
  return {
    sequences: [
      {
        id: "sq1",
        name: "متابعة بعد الافتتاحية",
        description: "متابعتان بعد رسالة الحملة الأولى",
        is_active: true,
        steps: [
          step("ss1", 1, 3, "send", "t3", "متابعة بعد 3 أيام"),
          step("ss2", 2, 4, "read", "t4", "رد: شكراً على الاهتمام"),
        ],
        created_at: isoAt(-60 * 24 * 10),
        updated_at: isoAt(-60 * 24 * 2),
      },
    ],
    enrollments: [
      enrollment("e1", "sq1", ["42", "شركة ريحان العقارية"], ["9", "محمد العتيبي"], {
        current_step: 1,
        next_run_at: isoAt(60 * 24 * 2),
        created_at: isoAt(-60 * 24 * 3),
      }),
      enrollment("e2", "sq1", ["43", "شركة باحة المشاريع"], ["10", "سارة القحطاني"], {
        current_step: 1,
        state: "stopped_reply",
        stop_reason: "reply",
        created_at: isoAt(-60 * 24 * 4),
      }),
      enrollment("e3", "sq1", ["47", "شركة ركائز العقارية"], null, {
        current_step: 2,
        state: "completed",
        created_at: isoAt(-60 * 24 * 6),
      }),
      enrollment("e4", "sq1", ["44", "شركة اختبار"], ["11", "اختبار واتساب"], {
        current_step: 0,
        state: "paused",
        stop_reason: "send_failed",
        created_at: isoAt(-60 * 24 * 5),
      }),
    ],
  };
}

function sequenceOut(ctx: Ctx, seq: Rec): Rec {
  const counts: Record<string, number> = {};
  for (const e of ctx.wa.sequencesArea.enrollments) {
    if (e.sequence_id !== seq.id) continue;
    const k = str(e.state);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const steps = (seq.steps as Rec[]).map((s) => {
    const t = ctx.wa.templates.find((x) => x.id === s.template_id);
    return { ...s, template_name: t ? t.name : s.template_name };
  });
  return { ...seq, steps, enrollment_counts: counts };
}

function enrollmentOut(ctx: Ctx, e: Rec): Rec {
  const seq = ctx.wa.sequencesArea.sequences.find((s) => s.id === e.sequence_id);
  return { ...e, sequence_name: seq?.name ?? null, steps_total: (seq?.steps as Rec[] | undefined)?.length ?? 0 };
}

/** Steps from a request body; a step without a template → 422 like the API's schema validation. */
function stepsFrom(ctx: Ctx, raw: unknown): Rec[] | null {
  if (!Array.isArray(raw)) return [];
  const out: Rec[] = [];
  for (const [i, item] of (raw as Rec[]).entries()) {
    const templateId = str(item.template_id);
    const t = ctx.wa.templates.find((x) => x.id === templateId);
    if (!t || !Number.isInteger(item.delay_days) || Number(item.delay_days) < 0) return null;
    out.push(step(nextId("ss"), i + 1, Number(item.delay_days), item.relative_to === "read" ? "read" : "send", templateId, str(t.name)));
  }
  return out;
}

/** Company → (contact, channel) like app.campaigns.audience.pick_channel, or a skip reason. */
function pickChannel(ctx: Ctx, companyId: string): { contact: Rec | null; reason: string | null } {
  if (!ctx.wa.companies.some((c) => c.id === companyId)) return { contact: null, reason: "not_found" };
  const contacts = ctx.wa.contacts.filter((c) => c.company_id === companyId);
  for (const contact of [...contacts].sort((a, b) => Number(Boolean(b.is_decision_maker)) - Number(Boolean(a.is_decision_maker)))) {
    const ch = ((contact.channels as Rec[] | undefined) ?? []).find((c) => waUsable(c));
    if (!ch) continue;
    const blocked = ctx.wa.blocklist.some((b) => b.value_e164 === ch.value_e164);
    if (contact.consent_status === "opted_out" || blocked) return { contact, reason: "opted_out" };
    return { contact, reason: null };
  }
  return { contact: null, reason: "no_mobile" };
}

export const handleSequences: Handler = async (ctx) => {
  const s = ctx.wa.sequencesArea;
  const { method, body } = ctx;

  if (ctx.path === "/api/sequences" && method === "GET") return ctx.reply(200, s.sequences.map((x) => sequenceOut(ctx, x)));
  if (ctx.path === "/api/sequences" && method === "POST") {
    const name = str(body.name).trim();
    const steps = stepsFrom(ctx, body.steps);
    if (!name || steps === null) return ctx.fail(422, "validation_error", "تحقق من الحقول المطلوبة", { fields: ["name", "steps"] });
    const seq: Rec = {
      id: nextId("sq"),
      name,
      description: body.description ?? null,
      is_active: body.is_active ?? true,
      steps,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    s.sequences.unshift(seq);
    return ctx.reply(201, sequenceOut(ctx, seq));
  }

  const enroll = ctx.match(/^\/api\/sequences\/([^/]+)\/enroll$/);
  if (enroll && method === "POST") {
    const seq = s.sequences.find((x) => x.id === enroll[0]);
    if (!seq) return ctx.fail(404, "not_found", "التسلسل غير موجود");
    if (!(seq.steps as Rec[]).length) return ctx.fail(409, "sequence_empty", "أضف خطوة واحدة على الأقل قبل التسجيل");
    const targets: string[] = [];
    if (body.campaign_id) {
      const campaignId = str(body.campaign_id);
      if (!ctx.wa.campaignsArea.campaigns.some((c) => c.id === campaignId)) return ctx.fail(404, "not_found", "الحملة غير موجودة");
      const statuses = Array.isArray(body.recipient_status) && body.recipient_status.length ? (body.recipient_status as string[]) : ["sent", "delivered", "read"];
      const recipients = ctx.wa.campaignsArea.recipients.filter((r) => r.campaign_id === campaignId);
      if (recipients.length) {
        for (const r of recipients) if (statuses.includes(str(r.status)) && r.company_id) targets.push(str(r.company_id));
      } else {
        // The campaigns mock keeps no recipients by default: c1 reached ريحان (read) and الأفق (delivered).
        const fallback: [string, string][] = campaignId === "c1" ? [["42", "read"], ["46", "delivered"]] : [["45", "sent"]];
        for (const [companyId, status] of fallback) if (statuses.includes(status)) targets.push(companyId);
      }
    }
    if (Array.isArray(body.company_ids)) for (const id of body.company_ids) targets.push(str(id));

    const enrolled: string[] = [];
    const skipped: Rec[] = [];
    const seen = new Set<string>();
    for (const companyId of targets) {
      if (seen.has(companyId)) continue;
      seen.add(companyId);
      const picked = pickChannel(ctx, companyId);
      const contact = picked.contact;
      let reason = picked.reason;
      if (!reason && s.enrollments.some((e) => e.sequence_id === seq.id && e.company_id === companyId && OPEN.includes(str(e.state)))) {
        reason = "already_enrolled";
      }
      if (reason) {
        skipped.push({ company_id: companyId, reason });
        continue;
      }
      const company = ctx.wa.companies.find((c) => c.id === companyId);
      const firstStep = (seq.steps as Rec[])[0];
      const e = enrollment(nextId("e"), str(seq.id), [companyId, str(company?.name)], contact ? [str(contact.id), str(contact.full_name)] : null, {
        next_run_at: firstStep?.relative_to === "read" ? null : isoAt(60 * 24 * Number(firstStep?.delay_days ?? 0)),
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      s.enrollments.unshift(e);
      enrolled.push(str(e.id));
    }
    return ctx.reply(200, { enrolled: enrolled.length, enrollment_ids: enrolled, skipped });
  }

  const one = ctx.match(/^\/api\/sequences\/([^/]+)$/);
  if (one) {
    const seq = s.sequences.find((x) => x.id === one[0]);
    if (!seq) return ctx.fail(404, "not_found", "التسلسل غير موجود");
    if (method === "GET") return ctx.reply(200, sequenceOut(ctx, seq));
    if (method === "PATCH") {
      if (body.steps !== undefined && body.steps !== null) {
        const steps = stepsFrom(ctx, body.steps);
        if (steps === null) return ctx.fail(422, "validation_error", "تحقق من خطوات التسلسل");
        seq.steps = steps;
      }
      for (const k of ["name", "description", "is_active"]) if (body[k] !== undefined) seq[k] = body[k];
      seq.updated_at = nowIso();
      return ctx.reply(200, sequenceOut(ctx, seq));
    }
    if (method === "DELETE") {
      const busy = s.enrollments.filter((e) => e.sequence_id === seq.id && OPEN.includes(str(e.state))).length;
      if (busy) return ctx.fail(409, "sequence_in_use", "أوقف التسجيلات النشطة قبل حذف التسلسل", { active: busy });
      s.sequences = s.sequences.filter((x) => x !== seq);
      s.enrollments = s.enrollments.filter((e) => e.sequence_id !== seq.id);
      return ctx.reply(204);
    }
  }

  if (ctx.path === "/api/enrollments" && method === "GET") {
    let items = [...s.enrollments];
    const sequenceId = ctx.q("sequence_id");
    if (sequenceId) items = items.filter((e) => e.sequence_id === sequenceId);
    const states = ctx.qa("state").flatMap((x) => x.split(","));
    if (states.length) items = items.filter((e) => states.includes(str(e.state)));
    items.sort((a, b) => str(b.created_at).localeCompare(str(a.created_at)));
    return ctx.reply(200, paginate(ctx, items.map((e) => enrollmentOut(ctx, e))));
  }
  const stop = ctx.match(/^\/api\/enrollments\/([^/]+)\/stop$/);
  if (stop && method === "POST") {
    const e = s.enrollments.find((x) => x.id === stop[0]);
    if (!e) return ctx.fail(404, "not_found", "التسجيل غير موجود");
    if (OPEN.includes(str(e.state))) {
      e.state = "stopped_manual";
      e.stop_reason = "manual";
      e.next_run_at = null;
      e.updated_at = nowIso();
    }
    return ctx.reply(200, enrollmentOut(ctx, e));
  }
  return false;
};
