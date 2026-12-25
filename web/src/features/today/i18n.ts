// Today screen wording. Titles and KPI labels stay in src/lib/i18n/ar.ts (ar.today).

export const todayText = {
  lanes: {
    replies: "ردود تنتظر",
    due: "متابعات مستحقة",
    overdue: "متأخرة",
    fresh: "جديد للتواصل",
  },
  empty: {
    replies: "لا توجد ردود تنتظر — أحسنت",
    due: "لا توجد متابعات مستحقة اليوم",
    overdue: "لا توجد مهام متأخرة",
    fresh: "لا توجد شركات جديدة للتواصل",
  },
  unavailable: "غير متاح بعد",
  unavailableHint: "تظهر هنا ردود واتساب بعد تشغيل صندوق الوارد.",
  hidden: (n: number) => `إظهار المخفي (${n})`,
  hiddenToast: "أُخفي لليوم",
  laneKeys: "مفاتيح الاختصار: J/K للتنقل، Enter للفتح، A للتنفيذ، S للإخفاء، Z للتأجيل",
  openAll: "عرض الكل",
  card: {
    open: "فتح",
    approve: "تنفيذ",
    hide: "إخفاء لليوم",
    snooze: "تأجيل",
    contactNow: "تواصل الآن",
    startCampaign: "إضافة إلى حملة",
    complete: "إنجاز",
    unread: (n: number) => `${n} غير مقروءة`,
    score: (n: number) => `الدرجة ${n}`,
    verified: "جوال متحقق على واتساب",
    notVerified: "لم يُتحقق من واتساب",
    noMessage: "بدون نص",
    unknownSender: "رقم غير معروف",
  },
  digest: {
    title: "ملخص اليوم من المساعد",
    refresh: "تحديث الملخص",
    refreshing: "جارٍ التحديث…",
    cached: "محفوظ من وقت سابق اليوم",
    failed: "تعذر تحديث الملخص",
  },
} as const;
