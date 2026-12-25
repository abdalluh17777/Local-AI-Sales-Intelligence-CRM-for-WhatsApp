// Arabic strings for الإعدادات › الوسوم.

export const tt = {
  title: "الوسوم",
  description: "وسوم تُلصق بالشركات وجهات الاتصال للتصفية والحملات. الحذف يزيل الوسم من كل السجلات.",
  newTag: "وسم جديد",
  editTag: (name: string) => `تعديل الوسم «${name}»`,
  search: "ابحث في الوسوم",
  tableLabel: "الوسوم",
  count: (n: number) => (n === 1 ? "وسم واحد" : n === 2 ? "وسمان" : `${n} وسوم`),
  cols: {
    tag: "الوسم",
    color: "اللون",
    usage: "الاستخدام",
    created: "أُنشئ",
    actions: "إجراءات",
  },
  usage: (n: number) => (n === 0 ? "غير مستخدم" : n === 1 ? "سجل واحد" : n === 2 ? "سجلان" : `${n} سجلات`),
  noColor: "بدون لون",
  edit: (name: string) => `تعديل ${name}`,
  remove: (name: string) => `حذف ${name}`,
  deleteTitle: "حذف الوسم",
  deleteBody: (name: string, n: number) =>
    n > 0 ? `حذف الوسم «${name}»؟ سيُزال من ${n} من السجلات.` : `حذف الوسم «${name}»؟`,
  empty: "لا توجد وسوم بعد",
  emptyHint: "أنشئ وسماً لتصنيف الشركات وجهات الاتصال.",
  noMatch: "لا توجد وسوم مطابقة",
  created: "أُنشئ الوسم",
  saved: "حُفظ الوسم",
  deleted: "حُذف الوسم",
  form: {
    name: "اسم الوسم",
    nameRequired: "اكتب اسم الوسم",
    color: "اللون",
    custom: "لون مخصص",
    preview: "المعاينة",
    create: "إنشاء الوسم",
  },
  palette: {
    emerald: "زمردي",
    blue: "أزرق",
    teal: "فيروزي",
    violet: "بنفسجي",
    pink: "وردي",
    amber: "كهرماني",
    red: "أحمر",
    gray: "رمادي",
  },
} as const;

/** The swatches offered in the tag form (any other colour comes from the native colour input). */
export const PALETTE: { value: string; label: string }[] = [
  { value: "#136b4e", label: tt.palette.emerald },
  { value: "#1d4ed8", label: tt.palette.blue },
  { value: "#0e7490", label: tt.palette.teal },
  { value: "#7c3aed", label: tt.palette.violet },
  { value: "#be185d", label: tt.palette.pink },
  { value: "#b45309", label: tt.palette.amber },
  { value: "#b91c1c", label: tt.palette.red },
  { value: "#52525b", label: tt.palette.gray },
];
