// In-memory CRM data for the e2e tests (companies, contacts, deals, tasks, settings sections…).
// Shapes follow api/openapi.json. Ids are strings; dates are ISO strings.

export type Rec = Record<string, unknown>;

export interface CrmState {
  seq: number;
  companies: Rec[];
  customValues: Record<string, Rec>;
  contacts: Rec[];
  tags: Rec[];
  entityTags: { entity_type: string; entity_id: string; tag_id: string }[];
  views: Rec[];
  customFields: Rec[];
  pipelines: Rec[];
  products: Rec[];
  deals: Rec[];
  quotes: Rec[];
  activities: Rec[];
  tasks: Rec[];
  attachments: Rec[];
  backups: Rec[];
  imports: Rec[];
  importAnalysis: Rec;
  audit: Rec[];
  conversations: Rec[] | null; // null → 404
  memory: Record<string, Rec[]> | null; // null → 404
  digest: string | null; // null → 503
  todayInbox: Rec | null; // null → 404
  /** WhatsApp verify behaviour: "ok" answers from waResults, "unavailable" → 503. */
  wa: "ok" | "unavailable";
  waResults: Record<string, boolean>;
  /** AI extraction: "unavailable" → 503, otherwise the candidates to return. */
  ai: "unavailable" | Rec[];
  restoreResult: Rec;
}

export const now = () => new Date();
export const isoAt = (offsetMinutes: number) => new Date(Date.now() + offsetMinutes * 60_000).toISOString();

const CITIES = ["الرياض", "جدة", "الدمام", "مكة", "الخبر"];
const CLASSES = ["A1", "A2", "B", "C", "E", "A1", "B", "A2"];
const NAMES = [
  "شركة باحة المشاريع للتطوير العقاري",
  "شركة روافد العمران",
  "مجموعة الأفق للتطوير",
  "شركة سنام العقارية",
  "شركة دار الأركان للتطوير",
  "شركة إتقان البناء",
  "مؤسسة الواحة للمقاولات",
  "شركة ركائز العقارية",
  "شركة مسار التطوير",
  "شركة البيان العقارية",
  "شركة نخبة الإعمار",
  "شركة صروح المستقبل",
  "شركة المدار العقارية",
  "شركة أبعاد التطوير",
  "شركة ريادة الإسكان",
  "شركة منازل الخليج",
  "شركة ثبات العقارية",
  "شركة أساس المدن",
  "شركة جسور التنمية",
  "شركة الربوة العقارية",
  "شركة سدير للتطوير",
  "شركة تلال الشرق",
  "شركة معالم الأرض",
  "شركة إعمار الجنوب",
  "شركة رحاب العقارية",
  "شركة المرسى للتطوير",
  "شركة رواسي البناء",
  "شركة هضاب العقارية",
  "شركة سما الرياض",
  "شركة اختبار",
];

function research(i: number, name: string, cls: string, score: number): Rec {
  return {
    "اسم الشركة": name,
    "المشروع/الحالة المختصرة": `مشروع سكني رقم ${i + 1} تحت الإنشاء`,
    "دليل النشاط/المشروع الحديث": "أكثر من موقع قيد التنفيذ هذا العام.",
    "المخاطر/النواقص": i % 3 === 0 ? "عدد فريق الموقع غير معروف، وصاحب قرار الاستلام غير مؤكد." : null,
    "الإجراء البيعي المقترح": "مكالمة تعريفية قصيرة، ثم عرض على أحد مشاريعهم.",
    "سبب التصنيف المدقق": "مشاريع متكررة ومواقع متعددة.",
    "قرار الاستهداف": "ابدأ فورًا",
    "فئة الجهة المدققة": "مطور سكني متكرر",
    "حالة التأهيل": "ساري حتى تاريخ نهاية التأهيل",
    "نهاية التأهيل": "2027-05-07",
    "التصنيف المدقق": cls,
    "درجة الملاءمة": score,
    "مصدر تدقيق إضافي": `https://company${i}.example/projects`,
    "مصدر التأهيل الرسمي URL": "https://registry.example/wafi",
    ...(i === 1 ? { last_contact_at: isoAt(-60 * 26), last_contact_kind: "call" } : {}),
  };
}

export function createCrmState(): CrmState {
  const created = "2026-10-01T08:00:00Z";
  const tags: Rec[] = [
    { id: "t1", name: "الحملة الأولى", color: "#136b4e", usage_count: 3, created_at: created },
    { id: "t2", name: "أولوية", color: "#b45309", usage_count: 1, created_at: created },
    { id: "t3", name: "معرض سيتي سكيب", color: null, usage_count: 0, created_at: created },
  ];
  const companies: Rec[] = NAMES.map((name, i) => {
    const cls = CLASSES[i % CLASSES.length] ?? "B";
    const score = 95 - i * 2;
    return {
      id: `c${i + 1}`,
      name,
      name_normalized: name,
      legal_name: null,
      type: "مطور عقاري",
      city: CITIES[i % CITIES.length] ?? null,
      region: null,
      website: i === 0 ? "https://baha.example" : null,
      linkedin: i === 0 ? "https://www.linkedin.com/company/baha-example" : null,
      general_phone: i === 0 ? "+966112345678" : null,
      general_email: i === 0 ? "info@baha.example" : null,
      lifecycle_stage: i === 2 ? "contacted" : i === 3 ? "opportunity" : "lead",
      audit_class: cls,
      fit_score: score,
      targeting_decision: "ابدأ فورًا",
      owner_user_id: i % 4 === 0 ? "1" : null,
      source: "import",
      is_archived: i === 28,
      research_json: research(i, name, cls, score),
      notes_summary: null,
      created_at: created,
      updated_at: isoAt(-i * 30),
      created_by: "1",
      updated_by: "1",
    };
  });
  // A duplicate pair for the duplicates page.
  companies.push({
    ...companies[1],
    id: "c99",
    name: "شركة روافد العمران للتطوير",
    name_normalized: "شركة روافد العمران للتطوير",
    city: "الرياض",
    website: "https://rawafid.example",
    audit_class: "B",
    fit_score: 70,
    research_json: { "اسم الشركة": "شركة روافد العمران للتطوير" },
  });

  const entityTags = [
    { entity_type: "company", entity_id: "c1", tag_id: "t1" },
    { entity_type: "company", entity_id: "c2", tag_id: "t1" },
    { entity_type: "company", entity_id: "c3", tag_id: "t1" },
    { entity_type: "company", entity_id: "c1", tag_id: "t2" },
  ];

  const channel = (
    id: string,
    contactId: string,
    kind: string,
    raw: string,
    e164: string | null,
    primary: boolean,
    wa: boolean | null,
  ): Rec => ({
    id,
    contact_id: contactId,
    kind,
    value_raw: raw,
    value_e164: e164,
    value_normalized: e164 ?? raw,
    is_primary: primary,
    wa_jid: wa ? `${(e164 ?? "").replace("+", "")}@s.whatsapp.net` : null,
    wa_checked_at: wa === null ? null : isoAt(-60 * 24 * 3),
    wa_exists: wa,
    wa_business_name: wa ? "باحة" : null,
    source: "import",
    confidence: null,
    created_at: created,
  });
  const contacts: Rec[] = [
    {
      id: "p1",
      company_id: "c1",
      company_name: NAMES[0],
      full_name: "محمد العتيبي",
      role: "مدير المشاريع",
      is_decision_maker: true,
      preferred_language: "ar",
      preferred_channel: "whatsapp",
      preferred_time: "صباحاً",
      consent_status: "implied_b2b",
      opted_out_at: null,
      notes: null,
      channels: [
        channel("ch1", "p1", "mobile", "0551234567", "+966551234567", true, true),
        channel("ch2", "p1", "email", "m.otaibi@baha.example", null, false, null),
      ],
      tags: [],
      created_at: created,
      updated_at: created,
      created_by: "1",
      updated_by: "1",
    },
    {
      id: "p2",
      company_id: "c1",
      company_name: NAMES[0],
      full_name: "الرقم العام",
      role: "عام",
      is_decision_maker: false,
      preferred_language: null,
      preferred_channel: null,
      preferred_time: null,
      consent_status: "unknown",
      opted_out_at: null,
      notes: null,
      channels: [
        channel("ch3", "p2", "landline", "0112345678", "+966112345678", true, null),
        channel("ch4", "p2", "mobile", "0509876543", "+966509876543", false, null),
      ],
      tags: [],
      created_at: created,
      updated_at: created,
      created_by: "1",
      updated_by: "1",
    },
    {
      id: "p3",
      company_id: "c2",
      company_name: NAMES[1],
      full_name: "سارة القحطاني",
      role: "مديرة التطوير",
      is_decision_maker: false,
      preferred_language: null,
      preferred_channel: null,
      preferred_time: null,
      consent_status: "unknown",
      opted_out_at: null,
      notes: null,
      channels: [channel("ch5", "p3", "mobile", "0561112222", "+966561112222", true, null)],
      tags: [],
      created_at: created,
      updated_at: created,
      created_by: "1",
      updated_by: "1",
    },
  ];

  const stages = [
    { id: "s1", name: "تأهيل", probability: 10, is_won: false, is_lost: false },
    { id: "s2", name: "عرض توضيحي", probability: 30, is_won: false, is_lost: false },
    { id: "s3", name: "عرض سعر", probability: 60, is_won: false, is_lost: false },
    { id: "s4", name: "تفاوض", probability: 80, is_won: false, is_lost: false },
    { id: "s5", name: "مكسوبة", probability: 100, is_won: true, is_lost: false },
    { id: "s6", name: "مفقودة", probability: 0, is_won: false, is_lost: true },
  ].map((s, i) => ({ ...s, pipeline_id: "pl1", sort_order: i }));
  const pipelines: Rec[] = [
    {
      id: "pl1",
      name: "المبيعات الرئيسية",
      is_default: true,
      sort_order: 0,
      stages,
      created_at: created,
      updated_at: created,
    },
  ];

  const products: Rec[] = [
    {
      id: "pr1",
      plan: "basic",
      name: "الأساسية",
      monthly_sar: 1250,
      annual_sar: 15000,
      limits_json: { billing: "annual" },
      is_active: true,
    },
    {
      id: "pr2",
      plan: "professional",
      name: "الاحترافية",
      monthly_sar: 2500,
      annual_sar: 30000,
      limits_json: { billing: "annual" },
      is_active: true,
    },
    {
      id: "pr3",
      plan: "enterprise",
      name: "المؤسسات",
      monthly_sar: null,
      annual_sar: null,
      limits_json: null,
      is_active: true,
    },
  ];

  const deal = (id: string, companyIdx: number, stageId: string, plan: string, value: number, prob: number): Rec => ({
    id,
    company_id: `c${companyIdx + 1}`,
    company_name: NAMES[companyIdx],
    primary_contact_id: null,
    primary_contact_name: null,
    pipeline_id: "pl1",
    stage_id: stageId,
    stage_name: stages.find((s) => s.id === stageId)?.name ?? null,
    title: `اشتراك معمار — ${NAMES[companyIdx]}`,
    plan,
    value_sar: value,
    probability: prob,
    weighted_value_sar: (value * prob) / 100,
    expected_close_on: "2026-11-15",
    lost_reason: null,
    won_at: null,
    lost_at: null,
    status: "open",
    owner_user_id: "1",
    owner_name: "عبدالله",
    created_at: created,
    updated_at: created,
    created_by: "1",
    updated_by: "1",
  });
  const deals: Rec[] = [
    deal("d1", 0, "s1", "professional", 30000, 10),
    deal("d2", 3, "s2", "basic", 15000, 30),
    deal("d3", 2, "s3", "professional", 30000, 60),
  ];

  const task = (id: string, title: string, dueMin: number | null, extra: Rec = {}): Rec => ({
    id,
    title,
    description: null,
    due_at: dueMin === null ? null : isoAt(dueMin),
    priority: "medium",
    status: "open",
    kind: "followup",
    company_id: "c1",
    company_name: NAMES[0],
    contact_id: null,
    contact_name: null,
    deal_id: null,
    assignee_user_id: "1",
    assignee_name: "عبدالله",
    completed_at: null,
    reminder_at: null,
    recurrence_rule: null,
    is_overdue: dueMin !== null && dueMin < 0,
    created_at: created,
    updated_at: created,
    created_by: "1",
    ...extra,
  });
  const tasks: Rec[] = [
    task("k1", "متابعة عرض باحة", 90, { priority: "high", kind: "call" }),
    task("k2", "إرسال ملف التعريف لروافد", -60 * 26, { company_id: "c2", company_name: NAMES[1] }),
    task("k3", "تأكيد موعد الديمو", 60 * 30, { kind: "demo", company_id: "c3", company_name: NAMES[2] }),
    task("k4", "مكالمة سابقة", -60 * 48, { status: "done", completed_at: isoAt(-60 * 40), is_overdue: false }),
  ];

  const activities: Rec[] = [
    {
      id: "a1",
      kind: "import",
      company_id: "c1",
      company_name: NAMES[0],
      contact_id: null,
      contact_name: null,
      deal_id: null,
      ref_table: null,
      ref_id: null,
      summary: "استيراد من ملف الشركات المدقق",
      payload_json: null,
      occurred_at: isoAt(-60 * 24 * 2),
      actor_user_id: "1",
      actor_name: "عبدالله",
      created_at: isoAt(-60 * 24 * 2),
    },
  ];

  const audit: Rec[] = [
    {
      id: "au1",
      actor_user_id: "1",
      actor_name: "عبدالله",
      action: "company.update",
      entity_type: "company",
      entity_id: "c1",
      before_json: { lifecycle_stage: "lead", owner_user_id: null, fit_score: 90 },
      after_json: { lifecycle_stage: "contacted", owner_user_id: "1", fit_score: 92 },
      at: isoAt(-30),
      ip: "127.0.0.1",
    },
    {
      id: "au2",
      actor_user_id: "2",
      actor_name: "سارة",
      action: "contact.create",
      entity_type: "contact",
      entity_id: "p3",
      before_json: null,
      after_json: { full_name: "سارة القحطاني", role: "مديرة التطوير" },
      at: isoAt(-120),
      ip: "127.0.0.1",
    },
    {
      id: "au3",
      actor_user_id: "1",
      actor_name: "عبدالله",
      action: "settings.update",
      entity_type: "settings",
      entity_id: "backup",
      before_json: { keep: 14 },
      after_json: { keep: 30 },
      at: isoAt(-60 * 24 * 3),
      ip: "127.0.0.1",
    },
  ];

  const backups: Rec[] = [
    {
      name: "salesai-2026-10-03-0230.zip",
      size: 5_242_880,
      created_at: isoAt(-60 * 10),
      reason: "nightly",
      manifest: { companies: 101 },
    },
    {
      name: "salesai-2026-10-02-0230.zip",
      size: 5_100_000,
      created_at: isoAt(-60 * 34),
      reason: "nightly",
      manifest: { companies: 100 },
    },
  ];

  const imports: Rec[] = [
    {
      id: "im1",
      file_name: "SalesAI_Leads_Audited.xlsx",
      sheet: "الشركات",
      mode: "append",
      status: "completed",
      mapping_json: null,
      rows_detected: 100,
      rows_imported: 100,
      rows_updated: 0,
      rows_skipped: 0,
      duplicates_json: [],
      backup_path: "data/backups/pre-import.zip",
      error: null,
      created_at: "2026-10-03T14:42:00Z",
      created_by: "1",
    },
  ];

  const importAnalysis: Rec = {
    import_id: "im2",
    file_name: "شركات_جديدة.xlsx",
    sheets: [
      { name: "الشركات", rows: 3, cols: 4, score: 0.9, header_row: 1, has_name: true },
      { name: "ملاحظات", rows: 2, cols: 2, score: 0.1, header_row: 1, has_name: false },
    ],
    suggested_sheet: "الشركات",
    suggested_header_row: 1,
    headers: ["اسم الشركة", "المدينة", "الهاتف", "ملاحظات"],
    // As the API: target field → source header.
    suggested_mapping: { name: "اسم الشركة", city: "المدينة", general_phone: "الهاتف" },
    sample_rows: [
      { "اسم الشركة": "شركة النخيل", المدينة: "الرياض", الهاتف: "0112223333", ملاحظات: "" },
      { "اسم الشركة": "شركة روافد العمران", المدينة: "جدة", الهاتف: "", ملاحظات: "مكررة" },
    ],
    target_fields: [
      { key: "name", label_ar: "اسم الشركة", kind: "core" },
      { key: "city", label_ar: "المدينة", kind: "core" },
      { key: "general_phone", label_ar: "الهاتف العام", kind: "core" },
      { key: "website", label_ar: "الموقع", kind: "core" },
      { key: "research", label_ar: "حقل بحث (يُحفظ كما هو)", kind: "research" },
    ],
    audit_sheets: { تدقيق: true },
  };

  return {
    seq: 1000,
    companies,
    customValues: { c1: { crm_segment: "مطور كبير" } },
    contacts,
    tags,
    entityTags,
    views: [
      {
        id: "v1",
        entity_type: "company",
        name: "A1 في الرياض",
        filters_json: { audit_class: ["A1"], city: ["الرياض"] },
        columns_json: [],
        sort_json: "-fit_score",
        owner_user_id: "1",
        is_shared: true,
        is_owner: true,
        created_at: created,
        updated_at: created,
      },
    ],
    customFields: [
      {
        id: "f1",
        entity_type: "company",
        key: "crm_segment",
        label_ar: "الشريحة",
        type: "select",
        options: ["مطور كبير", "مطور متوسط", "مقاول"],
        is_required: false,
        order: 0,
        created_at: created,
      },
    ],
    pipelines,
    products,
    deals,
    quotes: [],
    activities,
    tasks,
    attachments: [],
    backups,
    imports,
    importAnalysis,
    audit,
    conversations: null,
    memory: null,
    digest: null,
    todayInbox: null,
    wa: "ok",
    waResults: {},
    ai: "unavailable",
    restoreResult: {
      restored_db: "data/restore/crm.sqlite",
      safety_backup: "data/backups/before-restore.zip",
      manifest: { companies: 100 },
      integrity: "ok",
      instructions_ar: "أوقف النظام ثم شغّله من جديد لإكمال الاستعادة.",
      steps: ["أغلق نافذة النظام", "شغّل START_CRM.bat"],
    },
  };
}
