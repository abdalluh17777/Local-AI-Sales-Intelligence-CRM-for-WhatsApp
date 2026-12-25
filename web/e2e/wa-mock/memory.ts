// Memory mock (owned by the memory screen): documents with versions (every version is a row with its own id and a
// shared `key`), GET/POST/PATCH/DELETE, the knowledge reload (admin), «اسأل الذاكرة» and the bundle preview.
// `wa.ai` ("unavailable" / "disabled") also switches POST /api/memory/ask to 503 / 409.

import { isoAt, nextId, nowIso, str, type Ctx, type Handler, type Rec } from "./core";

export interface MemoryState {
  /** Every version of every document (newest active version = the document). */
  docs: Rec[];
  /** POST /api/memory/reload answer. */
  reload: Rec;
  /** `output` of POST /api/memory/ask. */
  askOutput: Rec;
}

/** YYYY-MM-DD `days` before today (UTC is close enough for the 30-day rule). */
export const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

function doc(id: string, key: string, kind: string, title: string, body: string, extra: Rec = {}): Rec {
  return {
    id,
    key,
    kind,
    company_id: null,
    title,
    body_md: body,
    version: 1,
    is_active: true,
    source_url: null,
    verified_on: daysAgo(5),
    priority: 3,
    tags: [],
    origin: "knowledge",
    path: key.startsWith("doc/") || key.startsWith("company/") ? null : key,
    created_at: isoAt(-60 * 24 * 20),
    updated_at: isoAt(-60 * 24 * 20),
    created_by: "1",
    updated_by: "1",
    ...extra,
  };
}

export function createMemoryState(): MemoryState {
  const docs: Rec[] = [
    doc(
      "mem1",
      "product/overview.md",
      "product",
      "نظرة عامة على منصة معمار",
      "## ما هي معمار\nمنصة لإدارة **استلام الوحدات** السكنية وتوثيق الملاحظات.\n\n## الفئة المستهدفة\n- المطورون العقاريون\n- مديرو المشاريع",
      { version: 1, is_active: false, priority: 1, tags: ["overview", "pitch"], created_at: isoAt(-60 * 24 * 40) },
    ),
    doc(
      "mem2",
      "product/overview.md",
      "product",
      "نظرة عامة على منصة معمار",
      "## ما هي معمار\nمنصة لإدارة **استلام الوحدات** السكنية وتوثيق الملاحظات وتسليمها للعملاء.\n\n## الفئة المستهدفة\n- المطورون العقاريون\n- مديرو المشاريع\n- شركات إدارة الأملاك",
      { version: 2, priority: 1, tags: ["overview", "pitch"], verified_on: daysAgo(5), source_url: "https://memar.example" },
    ),
    doc(
      "mem3",
      "product/pricing.md",
      "product",
      "الباقات والأسعار",
      "## الباقات\n1. الأساسية\n2. الاحترافية\n3. المؤسسات\n\n## التجربة\nتجربة مجانية لمدة **14 يوماً**.",
      { priority: 1, tags: ["pricing", "plans", "trial"], verified_on: daysAgo(45) },
    ),
    doc("mem4", "faq/integration.md", "faq", "أسئلة شائعة عن الربط", "## هل تدعم المنصة ربط عقود إيجار؟\nنعم، عبر التكامل مع منصة إيجار.\n<!-- tags: ejar -->", {
      priority: 2,
      tags: ["integration", "ejar"],
      verified_on: daysAgo(10),
    }),
    doc("mem5", "objections/existing-system.md", "objection", "اعتراض: لدينا نظام حالي", "## لدينا نظام حالي\nمعمار يكمّل النظام الحالي ولا يستبدله.", {
      priority: 2,
      tags: ["objection"],
      verified_on: null,
    }),
    doc("mem6", "playbooks/followup.md", "playbook", "دليل المتابعة بعد العرض", "## بعد العرض التوضيحي\n- أرسل ملخص العرض خلال يوم\n- اقترح موعداً للتجربة", {
      priority: 3,
      tags: ["followup"],
      verified_on: daysAgo(12),
    }),
    doc("mem7", "style/tone.md", "style", "الأسلوب والممنوعات", "## النبرة\nعربية فصحى مهنية بلمسة سعودية خفيفة.\n\n## الممنوعات\n- لا وعود بأسعار غير موثقة", {
      priority: 1,
      tags: ["tone", "forbidden"],
      verified_on: daysAgo(3),
    }),
    doc("mem8", "company/42/mem8", "company_note", "ريحان تفضل التواصل صباحاً", "مدير المشاريع يرد عادة بين ٩ و١١ صباحاً.", {
      company_id: "42",
      priority: 2,
      origin: "user",
      path: null,
      verified_on: daysAgo(2),
    }),
  ];
  return {
    docs,
    reload: {
      root: "C:\\local-ai-sales-intelligence-crm\\knowledge",
      files: 12,
      created: ["faq/new-questions.md"],
      updated: ["product/pricing.md", "style/tone.md"],
      reactivated: [],
      unchanged: 8,
      deactivated: ["playbooks/old.md"],
      skipped: ["README.md"],
      errors: [],
    },
    askOutput: {
      answer: "نعم، تدعم المنصة الربط مع منصة إيجار لتوثيق العقود، ويمكن تجربتها مجاناً.",
      cited_facts: [
        { text: "التكامل مع منصة إيجار", supported: true },
        { text: "خصم 30% للتعاقد السنوي", supported: false },
      ],
      needs_team: true,
      flags: ["unsupported_number:30"],
    },
  };
}

const keyOf = (d: Rec) => `${str(d.company_id)}|${str(d.key)}`;

function versionsOf(state: MemoryState, d: Rec): Rec[] {
  return state.docs.filter((x) => keyOf(x) === keyOf(d)).sort((a, b) => Number(a.version) - Number(b.version));
}

function newest(state: MemoryState, includeInactive: boolean): Rec[] {
  const latest = new Map<string, Rec>();
  for (const d of state.docs) {
    const k = keyOf(d);
    const cur = latest.get(k);
    if (!cur || Number(d.version) > Number(cur.version)) latest.set(k, d);
  }
  return [...latest.values()].filter((d) => includeInactive || d.is_active === true);
}

function detail(state: MemoryState, d: Rec): Rec {
  return {
    ...d,
    versions: versionsOf(state, d).map((v) => ({
      id: v.id,
      version: v.version,
      is_active: v.is_active,
      title: v.title,
      created_at: v.created_at,
      created_by: v.created_by,
    })),
  };
}

function bundleFor(ctx: Ctx, job: string): Rec {
  const { memoryArea: m } = ctx.wa;
  const active = newest(m, false);
  const style = active.filter((d) => d.kind === "style");
  const knowledge = job === "proofread" || job === "thread_summary" ? [] : active.filter((d) => ["product", "faq", "objection"].includes(str(d.kind)));
  const manifest: Rec[] = [
    ...style.map((d) => ({ group: "style", tokens: 120, protected: true, rank: 100, kind: "style", role: "forbidden", key: d.key, title: d.title, section: "الممنوعات", priority: d.priority, doc_id: d.id, version: d.version })),
    ...knowledge.map((d, i) => ({
      group: "knowledge",
      tokens: 180 + i * 20,
      protected: str(d.key).includes("pricing"),
      rank: 60 - i,
      kind: d.kind,
      key: d.key,
      title: d.title,
      section: "",
      priority: d.priority,
      doc_id: d.id,
      version: d.version,
      preamble: false,
      matched: (d.tags as string[]).slice(0, 2),
      future_field: { ignored: true },
    })),
  ];
  const companyId = ctx.q("company_id");
  if (companyId) manifest.push({ group: "company", tokens: 90, protected: true, rank: 70, kind: "company", company_id: companyId, fields: ["المدينة"] });
  const text = manifest.map((e) => `[${str(e.kind)}] ${str(e.title)}`).join("\n\n");
  return {
    job_kind: job,
    text: `=== الأسلوب والممنوعات ===\n${text}\n\nمنصة لإدارة استلام الوحدات السكنية.`,
    messages_text: "",
    tokens: manifest.reduce((a, e) => a + Number(e.tokens), 0),
    budget: Number(ctx.q("budget") ?? 6000),
    wanted_tags: job === "objection_answer" ? ["objection", "pricing", "reply"] : ["overview", "pricing"],
    manifest,
    dropped: [{ group: "knowledge", tokens: 640, rank: 12, kind: "playbook", key: "playbooks/followup.md", title: "دليل المتابعة بعد العرض", section: "بعد العرض التوضيحي", priority: 3 }],
  };
}

const JOBS = ["proofread", "hook_sentence", "opening_drafts", "reply_triage", "objection_answer", "template_variants", "thread_summary", "contact_extract", "shift_summary", "daily_digest", "call_note_structure"];

export const handleMemory: Handler = async (ctx) => {
  const { method, body } = ctx;
  if (!ctx.path.startsWith("/api/memory")) return false;
  const m = ctx.wa.memoryArea;

  if (ctx.path === "/api/memory" && method === "GET") {
    let items = newest(m, ctx.q("include_inactive") === "true");
    const kinds = ctx.qa("kind");
    if (kinds.length) items = items.filter((d) => kinds.includes(str(d.kind)));
    const company = ctx.q("company_id");
    if (company) items = items.filter((d) => d.company_id === company);
    const q = (ctx.q("q") ?? "").trim();
    if (q) items = items.filter((d) => `${str(d.title)}\n${str(d.body_md)}`.includes(q));
    items = items.sort((a, b) => `${str(a.kind)}|${str(a.key)}`.localeCompare(`${str(b.kind)}|${str(b.key)}`));
    return ctx.reply(200, { items, total: items.length });
  }

  if (ctx.path === "/api/memory/bundle" && method === "GET") {
    const job = ctx.q("job") ?? "reply_triage";
    if (!JOBS.includes(job)) return ctx.fail(404, "unknown_job", "مهمة ذكاء اصطناعي غير معروفة", { kind: job });
    return ctx.reply(200, bundleFor(ctx, job));
  }

  if (ctx.path === "/api/memory/reload" && method === "POST") {
    if (ctx.api.state.user.role !== "admin") return ctx.fail(403, "forbidden", "لا تملك صلاحية تنفيذ هذا الإجراء");
    return ctx.reply(200, m.reload);
  }

  if (ctx.path === "/api/memory/ask" && method === "POST") {
    if (ctx.wa.ai === "unavailable") return ctx.fail(503, "model_unavailable", "النموذج لا يستجيب الآن، أعد المحاولة بعد قليل");
    if (ctx.wa.ai === "disabled") return ctx.fail(409, "ai_disabled", "ميزات الذكاء الاصطناعي معطلة من الإعدادات");
    if (!str(body.question).trim()) return ctx.fail(422, "validation_error", "السؤال مطلوب");
    return ctx.reply(200, {
      job: {
        id: nextId("j"),
        kind: "objection_answer",
        status: "done",
        prompt_version: "objection_answer@1/s1",
        model: "crm-assistant",
        latency_ms: 2300,
        tokens_in: 1400,
        tokens_out: 160,
        error: null,
        created_at: nowIso(),
        created_by: "1",
      },
      output: m.askOutput,
      flags: [],
      suggestions: [],
    });
  }

  if (ctx.path === "/api/memory" && method === "POST") {
    const kind = str(body.kind);
    if (!kind || !str(body.title).trim() || !str(body.body_md).trim()) return ctx.fail(422, "validation_error", "البيانات المدخلة غير صحيحة");
    const id = nextId("mem");
    const companyId = body.company_id ? str(body.company_id) : null;
    if (kind === "company_note" && !companyId) return ctx.fail(422, "company_required", "ملاحظات الشركات تحتاج إلى شركة");
    const created = doc(id, companyId ? `company/${companyId}/${id}` : `doc/${id}`, kind, str(body.title).trim(), str(body.body_md), {
      company_id: companyId,
      priority: Number(body.priority ?? 3),
      tags: Array.isArray(body.tags) ? body.tags : [],
      source_url: body.source_url ?? null,
      verified_on: body.verified_on ?? null,
      origin: "user",
      path: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    m.docs.push(created);
    return ctx.reply(201, created);
  }

  const one = ctx.match(/^\/api\/memory\/([^/]+)$/);
  if (one) {
    const d = m.docs.find((x) => x.id === one[0]);
    if (!d) return ctx.fail(404, "not_found", "مستند الذاكرة غير موجود", { id: one[0] });
    if (method === "GET") return ctx.reply(200, detail(m, d));
    if (method === "PATCH") {
      const versions = versionsOf(m, d);
      const top = Math.max(...versions.map((v) => Number(v.version)));
      for (const v of versions) v.is_active = false;
      const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
      const next: Rec = {
        ...d,
        id: nextId("mem"),
        version: top + 1,
        is_active: true,
        title: has("title") && str(body.title).trim() ? str(body.title).trim() : d.title,
        body_md: has("body_md") && body.body_md !== null ? str(body.body_md) : d.body_md,
        tags: has("tags") && Array.isArray(body.tags) ? body.tags : d.tags,
        priority: has("priority") && body.priority !== null ? Number(body.priority) : d.priority,
        source_url: has("source_url") ? (body.source_url ?? null) : d.source_url,
        verified_on: has("verified_on") ? (body.verified_on ?? null) : d.verified_on,
        origin: d.origin === "knowledge" ? "knowledge" : "user",
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      m.docs.push(next);
      return ctx.reply(200, next);
    }
    if (method === "DELETE") {
      const versions = versionsOf(m, d);
      for (const v of versions) v.is_active = false;
      return ctx.reply(200, versions[versions.length - 1]);
    }
  }
  return false;
};
