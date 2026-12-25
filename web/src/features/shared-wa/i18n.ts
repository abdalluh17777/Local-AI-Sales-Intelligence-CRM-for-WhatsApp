// Arabic strings shared by the screens (WhatsApp, inbox, campaigns, sequences, templates, memory, reports).
// Screen-specific strings live in each feature's own i18n.ts; this file holds labels several screens use.

import type { Tone } from "@/lib/status";

export const wa = {
  common: {
    loadMore: "تحميل المزيد",
    refresh: "تحديث",
    search: "بحث",
    filter: "تصفية",
    all: "الكل",
    any: "أي",
    clear: "مسح",
    apply: "تطبيق",
    use: "استخدام",
    edit: "تعديل",
    reject: "رفض",
    accept: "اعتماد",
    acceptAll: "اعتماد الكل",
    delete: "حذف",
    copy: "نسخ",
    copied: "تم النسخ",
    csv: "تصدير CSV",
    table: "جدول",
    chart: "رسم",
    showTable: "عرض كجدول",
    showChart: "عرض كرسم",
    next: "التالي",
    previous: "السابق",
    optional: "اختياري",
    none: "—",
    unknownNumber: "رقم غير معروف",
    noResults: "لا توجد نتائج",
    reportUnavailable: "التقرير غير متاح بعد",
    reportUnavailableHint: "لم يُبنَ هذا التقرير في الخادم بعد، أو تعذر حسابه الآن.",
    adminOnly: "هذا الإجراء لمدير النظام فقط",
    page: (p: number, n: number) => `صفحة ${p} من ${n}`,
    rangeOf: (a: number, b: number, t: number) => `${a}–${b} من ${t}`,
    prevPage: "الصفحة السابقة",
    nextPage: "الصفحة التالية",
    count: (n: number) => `${n}`,
    latency: (ms: number) => `${(ms / 1000).toFixed(1)} ث`,
    minutes: (m: number) => `${m} دقيقة`,
    days: (d: number) => `${d} يوم`,
    sar: (v: string) => `${v} ر.س`,
  },

  attention: {
    label: "يحتاج انتباه",
    hint: "طلب إلغاء محتمل ينتظر قرارك؛ الإرسالات المنتظرة لهذا الشخص معلّقة",
  },

  ai: {
    badge: "اقتراح ذكي",
    unavailable: "الذكاء الاصطناعي غير متاح الآن",
    disabled: "ميزات الذكاء الاصطناعي معطلة من الإعدادات",
    running: "يعمل النموذج…",
    retry: "إعادة المحاولة",
    rejectReason: "سبب الرفض (اختياري)",
    rejected: "رُفض الاقتراح",
    accepted: "اُعتمد الاقتراح",
    citedFacts: "الحقائق المستشهد بها",
    unsupported: "غير موثّق في الذاكرة",
    needsTeam: "لا تكفي الذاكرة للإجابة؛ ارجع إلى الفريق",
    flags: "تنبيهات",
    editFirst: "عليه ملاحظات من المدقق الآلي: افتح «تعديل» وعدّل النص قبل استخدامه.",
    blocked: "حُجب هذا النص لأنه خالف قواعد الكتابة",
    heldCount: (n: number) => (n === 1 ? "حُجب نص مقترح واحد لأنه خالف قواعد الكتابة" : `حُجبت ${n} نصوص مقترحة لأنها خالفت قواعد الكتابة`),
  },

  proofread: {
    button: "تدقيق لغوي",
    running: "جارٍ التدقيق…",
    title: "نتيجة التدقيق",
    noChanges: "لا توجد تصحيحات، النص سليم",
    changes: "التصحيحات",
    acceptAll: "اعتماد التصحيح",
    dismiss: "تجاهل",
    toneFlags: "ملاحظات الأسلوب",
    placeholdersLost: "غيّر المدقق المتغيرات، فأُبقي النص الأصلي",
    reason: "السبب",
  },

  waStatus: {
    disconnected: "غير متصل",
    qr: "بانتظار المسح",
    connecting: "جارٍ الاتصال",
    connected: "متصل",
    logged_out: "تم تسجيل الخروج",
  } as Record<string, string>,

  messageStatus: {
    sending: "جارٍ الإرسال…",
    queued: "في الانتظار",
    sent: "أُرسلت",
    delivered: "وصلت",
    read: "قُرئت",
    played: "شُغّلت",
    failed: "فشلت",
  } as Record<string, string>,

  conversationState: {
    new: "جديدة",
    awaiting_reply: "بانتظار الرد",
    replied: "ردّ العميل",
    engaged: "قيد المتابعة",
    closed: "مغلقة",
    opted_out: "ألغى الاشتراك",
  } as Record<string, string>,

  intent: {
    interested: "مهتم",
    wants_details: "يريد تفاصيل",
    wants_price: "يسأل عن السعر",
    wants_demo: "يريد عرضاً توضيحياً",
    not_now: "ليس الآن",
    not_interested: "غير مهتم",
    wrong_person: "الشخص غير المناسب",
    redirect_to: "أحالنا إلى شخص آخر",
    question: "سؤال",
    opt_out: "طلب التوقف",
    suspected_opt_out: "طلب إلغاء محتمل",
    other: "أخرى",
  } as Record<string, string>,

  campaignStatus: {
    draft: "مسودة",
    review: "قيد المراجعة",
    scheduled: "مجدولة",
    running: "قيد الإرسال",
    paused: "متوقفة مؤقتاً",
    completed: "مكتملة",
    aborted: "ملغاة",
  } as Record<string, string>,

  recipientStatus: {
    pending: "بانتظار الاعتماد",
    approved: "معتمد",
    excluded: "مستبعد",
    scheduled: "مجدول",
    sent: "أُرسلت",
    delivered: "وصلت",
    read: "قُرئت",
    replied: "ردّ",
    failed: "فشلت",
    skipped: "تُخطّي",
    opted_out: "ألغى الاشتراك",
  } as Record<string, string>,

  color: {
    green: "أخضر",
    yellow: "أصفر",
    red: "أحمر",
  } as Record<string, string>,

  purpose: {
    opening: "افتتاحية",
    followup: "متابعة",
    value: "قيمة مضافة",
    breakup: "ختامية",
    reply: "رد",
    quick: "رد سريع",
  } as Record<string, string>,

  memoryKind: {
    product: "المنتج",
    faq: "أسئلة شائعة",
    objection: "الاعتراضات",
    playbook: "أدلة العمل",
    style: "الأسلوب",
    company_note: "ملاحظات الشركات",
  } as Record<string, string>,

  enrollmentState: {
    active: "نشط",
    paused: "متوقف مؤقتاً",
    stopped_reply: "توقف بالرد",
    completed: "اكتمل",
    stopped_manual: "أُوقف يدوياً",
  } as Record<string, string>,

  lifecycle: {
    lead: "عميل محتمل",
    contacted: "تم التواصل",
    qualified: "مؤهل",
    opportunity: "فرصة",
    customer: "عميل",
    lost: "خسارة",
    excluded: "مستبعد",
  } as Record<string, string>,

  personalization: {
    variables: "المتغيرات فقط",
    "variables+ai_hook": "المتغيرات + جملة افتتاحية من الذكاء الاصطناعي",
    ai_full_draft: "مسودة كاملة من الذكاء الاصطناعي",
  } as Record<string, string>,

  approval: {
    review_all: "مراجعة كل رسالة",
    review_flagged: "اعتماد الأخضر تلقائياً ومراجعة الباقي",
  } as Record<string, string>,

  picker: {
    company: "الشركة",
    companyPlaceholder: "ابحث عن شركة بالاسم…",
    contact: "جهة الاتصال",
    contactAuto: "جهة الاتصال الرئيسية",
    noCompany: "لم تُختر شركة",
    typeToSearch: "اكتب حرفين على الأقل",
    searching: "جارٍ البحث…",
    noMatches: "لا توجد شركات مطابقة",
  },
};

/** Label for an enum value from one of the maps above (the raw value when it is unknown). */
export function labelOf(map: Record<string, string>, value: string | null | undefined): string {
  if (!value) return wa.common.none;
  return map[value] ?? value;
}

export const WA_STATUS_TONE: Record<string, Tone> = {
  connected: "ok",
  qr: "warn",
  connecting: "warn",
  disconnected: "bad",
  logged_out: "bad",
};

export const MESSAGE_STATUS_TONE: Record<string, Tone> = {
  queued: "warn",
  sent: "ok",
  delivered: "ok",
  read: "info",
  played: "info",
  failed: "bad",
};

export const CONVERSATION_STATE_TONE: Record<string, Tone> = {
  new: "neutral",
  awaiting_reply: "warn",
  replied: "info",
  engaged: "info",
  closed: "neutral",
  opted_out: "bad",
};

export const CAMPAIGN_STATUS_TONE: Record<string, Tone> = {
  draft: "neutral",
  review: "warn",
  scheduled: "info",
  running: "ok",
  paused: "warn",
  completed: "neutral",
  aborted: "bad",
};

export const RECIPIENT_STATUS_TONE: Record<string, Tone> = {
  pending: "warn",
  approved: "ok",
  excluded: "neutral",
  scheduled: "warn",
  sent: "ok",
  delivered: "ok",
  read: "info",
  replied: "info",
  failed: "bad",
  skipped: "neutral",
  opted_out: "bad",
};

export const COLOR_TONE: Record<string, Tone> = { green: "ok", yellow: "warn", red: "bad" };

export const ENROLLMENT_TONE: Record<string, Tone> = {
  active: "ok",
  paused: "warn",
  stopped_reply: "info",
  completed: "neutral",
  stopped_manual: "neutral",
};

/** Intents that deserve attention first (warm/hot leads) get the info tone; negative ones neutral; opt-out bad. */
export const INTENT_TONE: Record<string, Tone> = {
  interested: "ok",
  wants_details: "ok",
  wants_price: "ok",
  wants_demo: "ok",
  question: "info",
  redirect_to: "info",
  not_now: "warn",
  wrong_person: "neutral",
  not_interested: "neutral",
  other: "neutral",
  opt_out: "bad",
  suspected_opt_out: "bad",
};

const FLAG_LABELS: Record<string, string> = {
  too_long: "أطول من الحد المسموح",
  link: "يحتوي رابطاً",
  not_arabic: "ليس بالعربية",
  uncited: "دون مصدر من الذاكرة",
  no_identity: "دون تعريف بالمرسل",
  no_opt_out_hint: "دون خيار التوقف",
  placeholders_lost: "غيّر المتغيرات",
  question: "صيغة سؤال",
  opt_out: "طلب التوقف",
  internal_leak: "يذكر معلومة داخلية",
  no_inbound: "لا رد من العميل",
  unsupported_claim: "ادعاء غير موثق",
  ungrounded_entity: "اسم أو رقم غير موجود في المحادثة",
  empty: "نص فارغ",
};

/** Arabic label of a model flag ("forbidden:قريبًا" → "عبارة ممنوعة: قريبًا"); unknown flags stay as they are. */
export function flagLabel(flag: string): string {
  const [code = "", arg] = flag.split(/:(.*)/s);
  if (code === "forbidden" && arg) return `عبارة ممنوعة: ${arg}`;
  if (code === "unsupported_number" && arg) return `رقم غير موثق: ${arg}`;
  if (code === "dialect" && arg) return `كلمة عامية: ${arg}`;
  return FLAG_LABELS[code] ?? flag;
}
