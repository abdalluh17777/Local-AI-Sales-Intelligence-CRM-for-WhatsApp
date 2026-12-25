// In-memory data for the WhatsApp e2e tests. Shapes follow api/openapi.json (ids are strings, dates ISO strings).
// Shared records (accounts, CRM records for the side panel and pickers, conversations, messages, AI suggestions,
// templates, blocklist) live here; each screen area keeps its own slice, created by its own module.

import { createCampaignsState, type CampaignsState } from "./campaigns";
import { isoAt, type Gate, type Rec } from "./core";
import { createMemoryState, type MemoryState } from "./memory";
import { createReportsState, type ReportsState } from "./reports";
import { createSequencesState, type SequencesState } from "./sequences";

export interface WaState {
  accounts: Rec[];
  /** Live QR per account id (GET /qr). */
  qr: Record<string, Rec>;
  blocklist: Rec[];
  companies: Rec[];
  contacts: Rec[];
  deals: Rec[];
  tasks: Rec[];
  conversations: Rec[];
  messages: Rec[];
  suggestions: Rec[];
  attachments: Rec[];
  templates: Rec[];
  aiStatus: Rec;
  aiJobs: Rec;
  /** Behaviour switches for the AI endpoints: "ok" | "unavailable" (503) | "disabled" (409 ai_disabled). */
  ai: "ok" | "unavailable" | "disabled";
  /** Ids of conversations whose next send answers 409 opted_out. */
  optedOut: Set<string>;
  /** `warnings` returned by POST /api/conversations/{id}/messages (e.g. ["خارج ساعات العمل"]). */
  sendWarnings: string[];
  /** Suspected opt-out holds by conversation id (`ConversationDetail.hold`), integrations. */
  holds: Record<string, Rec>;
  /** When set, POST /messages answers only once the test releases it (the API's ~20 s humanised gap). */
  sendGate: Gate | null;
  campaignsArea: CampaignsState;
  sequencesArea: SequencesState;
  memoryArea: MemoryState;
  reportsArea: ReportsState;
}

const channel = (id: string, contactId: string, e164: string, waExists: boolean | null, primary = true): Rec => ({
  id,
  contact_id: contactId,
  kind: "mobile",
  value_raw: `0${e164.slice(4)}`,
  value_e164: e164,
  value_normalized: e164,
  is_primary: primary,
  wa_jid: waExists ? `${e164.slice(1)}@s.whatsapp.net` : null,
  wa_checked_at: waExists === null ? null : isoAt(-60 * 24),
  wa_exists: waExists,
  wa_business_name: null,
  source: "import",
  confidence: null,
  created_at: isoAt(-60 * 24 * 10),
});

function company(id: string, name: string, city: string, cls: string, score: number, stage = "lead"): Rec {
  return {
    id,
    name,
    name_normalized: name,
    legal_name: null,
    type: "مطور عقاري",
    city,
    region: null,
    website: null,
    linkedin: null,
    general_phone: null,
    general_email: null,
    lifecycle_stage: stage,
    audit_class: cls,
    fit_score: score,
    targeting_decision: "target",
    owner_user_id: "1",
    source: "import",
    is_archived: false,
    research_json: { "المشروع/الحالة المختصرة": "مشروع سكني في شمال الرياض" },
    notes_summary: null,
    tags: [],
    created_at: isoAt(-60 * 24 * 30),
    updated_at: isoAt(-60 * 24),
    created_by: "1",
    updated_by: "1",
    counts: { open_tasks: 1, conversations: 1, deals: 1 },
  };
}

function contact(id: string, companyId: string, name: string, role: string, dm: boolean, channels: Rec[]): Rec {
  return {
    id,
    company_id: companyId,
    company_name: null,
    full_name: name,
    role,
    is_decision_maker: dm,
    preferred_language: null,
    preferred_channel: null,
    preferred_time: null,
    consent_status: "implied_b2b",
    opted_out_at: null,
    notes: null,
    channels,
    tags: [],
    created_at: isoAt(-60 * 24 * 20),
    updated_at: isoAt(-60 * 24),
    created_by: "1",
    updated_by: "1",
  };
}

export function account(id: string, label: string, status: string, phone: string | null, extra: Rec = {}): Rec {
  return {
    id,
    label,
    phone_e164: phone,
    status,
    last_connected_at: status === "connected" ? isoAt(-120) : null,
    daily_cap: null,
    warmup_started_on: "2026-09-20",
    is_default: false,
    cap_today: 15,
    sends_today: 0,
    created_at: isoAt(-60 * 24 * 14),
    updated_at: isoAt(-60),
    warnings: [],
    ...extra,
  };
}

export function conversation(id: string, extra: Rec): Rec {
  return {
    id,
    wa_account_id: "wa1",
    wa_jid: "966500000000@s.whatsapp.net",
    phone: "+966500000000",
    state: "awaiting_reply",
    company_id: null,
    company_name: null,
    contact_id: null,
    contact_name: null,
    contact_channel_id: null,
    is_unknown: false,
    push_name: null,
    unread_count: 0,
    last_inbound_at: null,
    last_outbound_at: isoAt(-60 * 5),
    last_activity_at: isoAt(-60 * 5),
    awaiting_until: null,
    assigned_user_id: null,
    intent: null,
    ai_summary: null,
    last_message: null,
    created_at: isoAt(-60 * 24 * 3),
    ...extra,
  };
}

export function message(id: string, conversationId: string, extra: Rec): Rec {
  return {
    id,
    conversation_id: conversationId,
    direction: "outbound",
    wa_message_id: `WA-${id}`,
    body: null,
    media_path: null,
    media_mime: null,
    media_kind: null,
    status: "sent",
    status_at: null,
    error: null,
    template_id: null,
    template_variant_id: null,
    campaign_id: null,
    sequence_step_id: null,
    sent_by_user_id: null,
    occurred_at: isoAt(-60),
    quoted_wa_message_id: null,
    unknown_delivery: false,
    reactions: [],
    push_name: null,
    ...extra,
  };
}

export function suggestion(id: string, kind: string, payload: Rec, extra: Rec = {}): Rec {
  return {
    id,
    job_id: "j1",
    kind,
    conversation_id: "77",
    company_id: "42",
    contact_id: "9",
    payload,
    decision: "pending",
    decided_by: null,
    decided_at: null,
    final_text: null,
    created_at: isoAt(-30),
    ...extra,
  };
}

export function template(id: string, name: string, purpose: string, body: string, extra: Rec = {}): Rec {
  return {
    id,
    name,
    channel: "whatsapp",
    purpose,
    audience_class: null,
    body,
    variables_json: null,
    requires_ai_hook: false,
    is_active: true,
    sent_count: 0,
    replied_count: 0,
    reply_rate: null,
    performance: {},
    placeholders: [],
    variables: [],
    has_link: false,
    variants: [],
    created_at: isoAt(-60 * 24 * 7),
    updated_at: isoAt(-60 * 24),
    ...extra,
  };
}

export function createWaState(): WaState {
  const companies = [
    company("42", "شركة ريحان العقارية", "الرياض", "A1", 86, "contacted"),
    company("43", "شركة باحة المشاريع", "جدة", "B", 64, "contacted"),
    company("44", "شركة اختبار", "الرياض", "C", 40),
    company("45", "شركة سنام العقارية", "الدمام", "A2", 72, "contacted"),
    company("46", "مجموعة الأفق للتطوير", "الرياض", "A2", 70),
    company("47", "شركة ركائز العقارية", "مكة", "B", 58),
  ];
  const contacts = [
    contact("9", "42", "محمد العتيبي", "مدير المشاريع", true, [channel("ch9", "9", "+966551112222", true)]),
    contact("10", "43", "سارة القحطاني", "مديرة التسويق", false, [channel("ch10", "10", "+966552223333", true)]),
    contact("11", "44", "اختبار واتساب", "مدير", true, [channel("ch11", "11", "+966500000001", true)]),
    contact("12", "45", "فهد الدوسري", "المدير التنفيذي", true, [channel("ch12", "12", "+966553334444", true)]),
    contact("13", "46", "نورة الشهري", "مديرة المشتريات", false, [channel("ch13", "13", "+966554445555", null)]),
  ];

  const conversations = [
    conversation("77", {
      wa_jid: "966551112222@s.whatsapp.net",
      phone: "+966551112222",
      state: "replied",
      company_id: "42",
      company_name: "شركة ريحان العقارية",
      contact_id: "9",
      contact_name: "محمد العتيبي",
      contact_channel_id: "ch9",
      unread_count: 2,
      intent: "interested",
      last_inbound_at: isoAt(-12),
      last_activity_at: isoAt(-12),
      last_message: { id: "m5", body: "مهتم، أرسلوا التفاصيل والأسعار", direction: "inbound", status: "read", occurred_at: isoAt(-12) },
    }),
    conversation("78", {
      wa_jid: "966552223333@s.whatsapp.net",
      phone: "+966552223333",
      state: "awaiting_reply",
      company_id: "43",
      company_name: "شركة باحة المشاريع",
      contact_id: "10",
      contact_name: "سارة القحطاني",
      contact_channel_id: "ch10",
      last_activity_at: isoAt(-60 * 3),
      last_message: { id: "m20", body: "السلام عليكم أستاذة سارة، معك عبدالله من معمار…", direction: "outbound", status: "read", occurred_at: isoAt(-60 * 3) },
    }),
    conversation("79", {
      wa_jid: "966551234567@s.whatsapp.net",
      phone: "+966551234567",
      state: "replied",
      is_unknown: true,
      push_name: "م. خالد",
      ai_summary: "م. خالد",
      unread_count: 1,
      intent: "question",
      last_inbound_at: isoAt(-40),
      last_activity_at: isoAt(-40),
      last_message: { id: "m30", body: "ما هي المنصة بالضبط؟ وهل تدعم التطبيق الجوال؟", direction: "inbound", status: "read", occurred_at: isoAt(-40) },
    }),
    conversation("80", {
      wa_jid: "966553334444@s.whatsapp.net",
      phone: "+966553334444",
      state: "opted_out",
      company_id: "45",
      company_name: "شركة سنام العقارية",
      contact_id: "12",
      contact_name: "فهد الدوسري",
      contact_channel_id: "ch12",
      intent: "opt_out",
      last_activity_at: isoAt(-60 * 26),
      last_message: { id: "m40", body: "توقف", direction: "inbound", status: "read", occurred_at: isoAt(-60 * 26) },
    }),
  ];

  const messages = [
    message("m1", "77", {
      body: "السلام عليكم م. محمد، معك عبدالله من معمار. لاحظنا مشروعكم السكني في شمال الرياض…",
      status: "read",
      campaign_id: "c1",
      template_id: "t1",
      occurred_at: isoAt(-60 * 26),
    }),
    message("m2", "77", { body: "مخطط المشروع", media_kind: "image", media_mime: "image/jpeg", media_path: "E:\\x\\m2.jpg", status: "delivered", occurred_at: isoAt(-60 * 25) }),
    message("m3", "77", { body: "عرض الأسعار.pdf", media_kind: "document", media_mime: "application/pdf", media_path: "E:\\x\\quote.pdf", status: "failed", error: "fake-failure", occurred_at: isoAt(-60 * 24) }),
    message("m4", "77", {
      direction: "inbound",
      body: "وعليكم السلام، من أنتم بالضبط؟",
      status: "read",
      push_name: "محمد",
      occurred_at: isoAt(-30),
      reactions: [{ emoji: "👍", from_me: true }],
    }),
    message("m5", "77", {
      direction: "inbound",
      body: "مهتم، أرسلوا التفاصيل والأسعار",
      status: "read",
      quoted_wa_message_id: "WA-m1",
      occurred_at: isoAt(-12),
    }),
    message("m20", "78", { body: "السلام عليكم أستاذة سارة، معك عبدالله من معمار…", status: "read", occurred_at: isoAt(-60 * 3) }),
    message("m30", "79", { direction: "inbound", body: "ما هي المنصة بالضبط؟ وهل تدعم التطبيق الجوال؟", status: "read", push_name: "م. خالد", occurred_at: isoAt(-40) }),
    message("m40", "80", { direction: "inbound", body: "توقف", status: "read", occurred_at: isoAt(-60 * 26) }),
  ];

  const suggestions = [
    suggestion("s1", "reply", { source: "reply_triage", intent: "interested", label: "إرسال التفاصيل", text: "أهلاً م. محمد، يسعدنا اهتمامكم. أرسل لكم الآن ملخص المنصة، ومتى يناسبكم عرض توضيحي قصير؟", flags: [] }),
    suggestion("s2", "reply", { source: "reply_triage", intent: "interested", label: "طلب موعد", text: "شكراً لاهتمامكم. هل يناسبكم اتصال قصير غداً الساعة 11 صباحاً؟", flags: [] }),
    suggestion("s3", "reply", { source: "reply_triage", intent: "interested", label: "الأسعار", text: "الأسعار تعتمد على عدد الوحدات؛ سأرسل لكم العرض المناسب بعد معرفة حجم المشروع.", flags: [] }),
    suggestion("s4", "update", {
      intent: "interested",
      summary: "العميل مهتم ويطلب التفاصيل والأسعار",
      lifecycle_stage: "qualified",
      deal_stage_hint: null,
      next_followup_days: 2,
      tasks: [{ title: "إرسال عرض الأسعار لشركة ريحان", due_in_days: 1 }],
      new_contact: null,
      opt_out: false,
    }),
    suggestion("s5", "contact", {
      source: "reply_triage",
      new_contact: { name: "خالد الشمري", role: "مدير المشتريات", phone: "+966551239999", email: null, phones: ["0551239999"], phones_e164: ["+966551239999"], emails: [] },
      confidence: 0.8,
      existing: [],
    }),
  ];

  const templates = [
    template(
      "t1",
      "افتتاحية ريحان",
      "opening",
      "السلام عليكم {{contact.honorific}} {{contact.first_name}}، {معك|أنا} {{sender.sender_name}} من {{sender.company}}.\n{{ai_hook}}\nهل يناسبكم أن أرسل نبذة قصيرة؟",
      {
        audience_class: "A1",
        requires_ai_hook: true,
        sent_count: 40,
        replied_count: 9,
        reply_rate: 0.225,
        placeholders: ["{{contact.honorific}}", "{{contact.first_name}}", "{{sender.sender_name}}", "{{sender.company}}", "{{ai_hook}}"],
        variables: ["contact.honorific", "contact.first_name", "sender.sender_name", "sender.company", "ai_hook"],
        variants: [
          {
            id: "v1",
            template_id: "t1",
            label: "A",
            body: "السلام عليكم {{contact.honorific}} {{contact.first_name}}…",
            weight: 2,
            placeholders: [],
            has_link: false,
            stats: { sent: 25, replied: 7, reply_rate: 0.28 },
            created_at: isoAt(-60 * 24 * 7),
            updated_at: isoAt(-60 * 24 * 7),
          },
          {
            id: "v2",
            template_id: "t1",
            label: "B",
            body: "مرحباً {{contact.first_name}}، معك {{sender.sender_name}}…",
            weight: 1,
            placeholders: [],
            has_link: false,
            stats: { sent: 15, replied: 2, reply_rate: 0.133 },
            created_at: isoAt(-60 * 24 * 7),
            updated_at: isoAt(-60 * 24 * 7),
          },
        ],
      },
    ),
    template("t2", "رد سريع: إرسال العرض", "quick", "أهلاً {{contact.first_name}}، أرسلت لكم الآن عرض {{company.name}} المختصر.", {
      placeholders: ["{{contact.first_name}}", "{{company.name}}"],
      variables: ["contact.first_name", "company.name"],
    }),
    template("t3", "متابعة بعد 3 أيام", "followup", "{{contact.honorific}} {{contact.first_name}}، أتابع معكم رسالتي السابقة بخصوص {{company.name}}.", {
      sent_count: 12,
      replied_count: 2,
      reply_rate: 0.167,
      placeholders: ["{{contact.honorific}}", "{{contact.first_name}}", "{{company.name}}"],
      variables: ["contact.honorific", "contact.first_name", "company.name"],
    }),
    template("t4", "رد: شكراً على الاهتمام", "reply", "شكراً لاهتمامكم، سنتواصل معكم قريباً.", { is_active: true }),
  ];

  return {
    accounts: [
      account("wa1", "WA-1", "connected", "+966500000001", { is_default: true, daily_cap: 30, cap_today: 30, sends_today: 4 }),
      account("wa2", "WA-2", "disconnected", null),
    ],
    qr: {},
    blocklist: [
      { id: "b1", value_e164: "+966553334444", wa_jid: "966553334444@s.whatsapp.net", reason: "طلب إلغاء الاشتراك: «توقف»", source: "opt_out_keyword", created_by: null, created_at: isoAt(-60 * 26) },
      { id: "b2", value_e164: "+966559998888", wa_jid: null, reason: "رقم شخصي", source: "manual", created_by: "1", created_at: isoAt(-60 * 24 * 5) },
    ],
    companies,
    contacts,
    deals: [
      {
        id: "d1",
        company_id: "42",
        company_name: "شركة ريحان العقارية",
        primary_contact_id: "9",
        primary_contact_name: "محمد العتيبي",
        pipeline_id: "p1",
        stage_id: "st2",
        stage_name: "عرض توضيحي",
        title: "اشتراك احترافي — ريحان",
        plan: "professional",
        value_sar: 48000,
        probability: 40,
        weighted_value_sar: 19200,
        expected_close_on: "2026-11-15",
        lost_reason: null,
        won_at: null,
        lost_at: null,
        status: "open",
        owner_user_id: "1",
        owner_name: "عبدالله",
        created_at: isoAt(-60 * 24 * 3),
        updated_at: isoAt(-60 * 24),
        created_by: "1",
        updated_by: "1",
      },
    ],
    tasks: [
      {
        id: "tk1",
        title: "الاتصال بمحمد العتيبي",
        description: null,
        due_at: isoAt(60 * 20),
        priority: "high",
        status: "open",
        kind: "call",
        company_id: "42",
        company_name: "شركة ريحان العقارية",
        contact_id: "9",
        contact_name: "محمد العتيبي",
        deal_id: null,
        assignee_user_id: "1",
        assignee_name: "عبدالله",
        completed_at: null,
        reminder_at: null,
        recurrence_rule: null,
        is_overdue: false,
        created_at: isoAt(-60 * 24),
        updated_at: isoAt(-60 * 24),
        created_by: "1",
      },
    ],
    conversations,
    messages,
    suggestions,
    attachments: [],
    templates,
    aiStatus: {
      enabled: true,
      model: "crm-assistant",
      settings: { model: "crm-assistant", enabled: true, think_on_triage: false, temperature_drafts: 0.7, temperature_structured: 0.2 },
      ollama: { status: "ok", ollama: "0.12.3", model: "crm-assistant", installed: true, loaded: true, gpu_percent: 100, vram_gb: 9.4, message_ar: "النموذج جاهز على المعالج الرسومي" },
      prompt_versions: { proofread: "proofread@1/s1", reply_triage: "reply_triage@1/s1" },
      latency: {
        reply_triage: { count: 12, done: 11, failed: 1, p50_ms: 9800, p95_ms: 14200 },
        proofread: { count: 30, done: 30, failed: 0, p50_ms: 2100, p95_ms: 3900 },
      },
      auto_hooks: true,
    },
    aiJobs: {
      items: [],
      stats: {
        reply_triage: { count: 12, done: 11, failed: 1, p50_ms: 9800, p95_ms: 14200 },
        proofread: { count: 30, done: 30, failed: 0, p50_ms: 2100, p95_ms: 3900 },
        objection_answer: { count: 4, done: 4, failed: 0, p50_ms: 6100, p95_ms: 7400 },
      },
    },
    ai: "ok",
    optedOut: new Set<string>(),
    sendWarnings: [],
    holds: {},
    sendGate: null,
    campaignsArea: createCampaignsState(),
    sequencesArea: createSequencesState(),
    memoryArea: createMemoryState(),
    reportsArea: createReportsState(),
  };
}
