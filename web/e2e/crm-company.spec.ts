import { expect, gotoReady, loggedIn, reloadReady, test } from "./crm-fixtures";

const COMPANY = "/companies/c1";

test.describe("ملف الشركة", () => {
  test("overview: header, suggested action, research cards (risks first), all fields and custom fields", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, COMPANY);
    await expect(page.getByRole("heading", { level: 1, name: "شركة باحة المشاريع للتطوير العقاري" })).toBeVisible();
    await expect(page.getByTestId("suggested-action")).toContainText("مكالمة تعريفية قصيرة، ثم عرض على أحد مشاريعهم.");
    const cards = page.getByTestId("research-cards");
    await expect(cards.getByRole("region").first()).toHaveAccessibleName("المخاطر/النواقص");
    await expect(page.getByTestId("research-risks")).toContainText("عدد فريق الموقع غير معروف");
    await expect(cards.getByRole("region", { name: "حالة التأهيل ونهايته" })).toContainText("حتى 7 مايو 2027");
    await expect(cards.getByRole("region", { name: "المصادر" }).getByRole("link")).toHaveCount(2);
    const all = page.getByTestId("research-all");
    await all.locator("summary").click();
    await expect(all.getByRole("table", { name: "كل الحقول" })).toContainText("سبب التصنيف المدقق");

    const form = page.getByTestId("custom-fields-form");
    await form.getByRole("combobox", { name: "الشريحة" }).click();
    await page.getByRole("option", { name: "مقاول" }).click();
    await form.getByRole("button", { name: "حفظ" }).click();
    await expect(form.getByText("تم الحفظ")).toBeVisible();
    await expect.poll(() => api.callsTo("PUT", "/api/companies/c1/custom-values")[0]?.body).toEqual({ crm_segment: "مقاول" });
  });

  test("header edits: inline name, lifecycle stage, tags; tabs live in the URL hash", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, COMPANY);
    await page.getByRole("button", { name: "تعديل الاسم" }).click();
    await page.getByLabel("اسم الشركة").fill("باحة للتطوير");
    await page.getByLabel("اسم الشركة").press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "باحة للتطوير" })).toBeVisible();
    await expect.poll(() => api.callsTo("PATCH", "/api/companies/c1")[0]?.body).toEqual({ name: "باحة للتطوير" });

    await page.getByTestId("company-stage").click();
    await page.getByRole("option", { name: "مؤهل" }).click();
    await expect.poll(() => api.callsTo("PATCH", "/api/companies/c1").length).toBe(2);
    await expect.poll(() => api.callsTo("PATCH", "/api/companies/c1")[1]?.body).toEqual({ lifecycle_stage: "qualified" });

    const header = page.getByTestId("company-header");
    await header.getByRole("button", { name: "إزالة الوسم أولوية" }).click();
    await expect.poll(() => api.callsTo("POST", "/api/tags/unassign").length).toBe(1);
    await expect.poll(() => api.callsTo("POST", "/api/tags/unassign")[0]?.body).toEqual({
      entity_type: "company",
      entity_ids: ["c1"],
      tag_ids: ["t2"],
    });
    await header.getByRole("button", { name: "إضافة وسم" }).click();
    await page.getByRole("combobox", { name: /ابحث عن وسم/ }).fill("عميل مهم");
    await page.getByRole("option", { name: "إنشاء الوسم «عميل مهم»" }).click();
    await expect.poll(() => api.callsTo("POST", "/api/tags/assign").length).toBe(1);
    await expect.poll(() => api.callsTo("POST", "/api/tags").at(-1)?.body).toEqual({ name: "عميل مهم" });

    await page.getByRole("tab", { name: /جهات الاتصال/ }).click();
    await expect(page).toHaveURL(/#contacts$/);
    await reloadReady(page);
    await expect(page.getByRole("tab", { name: /جهات الاتصال/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("contact-card")).toHaveCount(2);
  });

  test("contacts tab: add a contact, then a channel shows its normalised E.164 value and kind", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, `${COMPANY}#contacts`);
    await page.getByRole("button", { name: "إضافة جهة اتصال" }).click();
    const drawer = page.getByTestId("contact-drawer");
    await drawer.getByLabel("الاسم الكامل").fill("خالد السبيعي");
    await drawer.getByLabel("الدور / المسمى").fill("مدير الإنشاءات");
    await drawer.getByRole("switch", { name: "صاحب قرار" }).click();
    await drawer.getByRole("button", { name: "إضافة", exact: true }).click();
    await expect(drawer.getByRole("heading", { name: "خالد السبيعي" })).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/contacts")[0]?.body).toMatchObject({
      full_name: "خالد السبيعي",
      role: "مدير الإنشاءات",
      company_id: "c1",
      is_decision_maker: true,
      consent_status: "unknown",
    });

    const add = drawer.getByRole("form", { name: "إضافة قناة" });
    await add.getByLabel("الرقم أو البريد أو الرابط").fill("٠٥٥١٢٣٤٥٦٧");
    await add.getByRole("button", { name: "إضافة قناة" }).click();
    await expect(drawer.getByTestId("channel-normalised")).toContainText("+966551234567");
    await expect(drawer.getByTestId("channel-normalised")).toContainText("جوال");
    await add.getByLabel("الرقم أو البريد أو الرابط").fill("011 234 5678");
    await add.getByRole("button", { name: "إضافة قناة" }).click();
    await expect(drawer.getByTestId("channel-normalised")).toContainText("+966112345678");
    await expect(drawer.getByTestId("channel-normalised")).toContainText("هاتف ثابت");
    // Every phone type can be checked on WhatsApp; a landline / 920 number is used only once a check confirms it.
    await expect(drawer.getByText("لا يُستخدم لواتساب إلا بعد التحقق")).toBeVisible();
    await expect(drawer.getByRole("button", { name: "تحقق على واتساب" })).toHaveCount(2);

    // The user's report (14 Oct 2026): a company WhatsApp number on a 920 line.
    await add.getByLabel("الرقم أو البريد أو الرابط").fill("+966920000210");
    await add.getByRole("button", { name: "إضافة قناة" }).click();
    await expect(drawer.getByTestId("channel-normalised")).toContainText("+966920000210");
    const unified = drawer.getByRole("listitem").filter({ hasText: "+966920000210" });
    await expect(unified).toContainText("رقم موحد 920");
    await expect(unified).toContainText("لا يُستخدم لواتساب إلا بعد التحقق");
    await unified.getByRole("button", { name: "تحقق على واتساب" }).click();
    await expect(unified).toContainText("على واتساب");
    await expect(unified).not.toContainText("لا يُستخدم لواتساب إلا بعد التحقق");
  });

  test("verify on WhatsApp: result badge, and «البوابة غير متاحة» when the gateway is down", async ({
    page,
    api,
    crm,
  }) => {
    loggedIn(api);
    await gotoReady(page, `${COMPANY}#contacts`);
    await page.getByRole("button", { name: "تعديل الرقم العام" }).click();
    const drawer = page.getByTestId("contact-drawer");
    const mobile = drawer.getByTestId("channel-ch4");
    await expect(mobile).toContainText("لم يُتحقق");
    await mobile.getByRole("button", { name: "تحقق على واتساب" }).click();
    await expect(mobile).toContainText("على واتساب");
    await expect(mobile).toContainText("حساب أعمال");
    await expect.poll(() => api.callsTo("POST", "/api/contacts/p2/channels/ch4/verify")).toHaveLength(1);

    crm.wa = "unavailable";
    await mobile.getByRole("button", { name: "تحقق على واتساب" }).click();
    await expect(mobile).toContainText("البوابة غير متاحة");

    crm.wa = "ok";
    crm.waResults.ch4 = false;
    await mobile.getByRole("button", { name: "تحقق على واتساب" }).click();
    await expect(mobile).toContainText("ليس على واتساب");
  });

  test("timeline: logging a call with a next follow-up creates a task", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, `${COMPANY}#timeline`);
    const form = page.getByTestId("log-activity-form");
    await form.getByRole("radio", { name: "مكالمة" }).click();
    await form.getByLabel("الملخص").fill("اتصال مع مدير المشاريع، طلب عرضاً تجريبياً");
    await form.getByLabel("النتيجة").fill("مهتم");
    await form.getByLabel("المدة (دقيقة)").fill("12");
    await form.getByLabel("المتابعة التالية").fill("2026-10-08T10:00");
    await form.getByRole("button", { name: "تسجيل نشاط" }).click();
    await expect(
      page.locator("[data-sonner-toast]").filter({ hasText: "تم تسجيل النشاط وإنشاء مهمة متابعة" }),
    ).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/activities")[0]?.body).toEqual({
      kind: "call",
      summary: "اتصال مع مدير المشاريع، طلب عرضاً تجريبياً",
      company_id: "c1",
      contact_id: null,
      deal_id: null,
      payload_json: { outcome: "مهتم", duration_min: 12, next_followup_at: "2026-10-08T07:00:00.000Z" },
    });
    await expect(page.getByTestId("activity-item").first()).toContainText("اتصال مع مدير المشاريع");

    await page.getByRole("button", { name: "اجتماع" }).click(); // filter chip
    await expect(page.getByTestId("activity-item")).toHaveCount(0);
    await page.getByRole("button", { name: "كل الأنواع" }).click();

    await page.getByRole("tab", { name: /المهام/ }).click();
    await expect(page.getByTestId("company-tasks")).toContainText("متابعة: اتصال مع مدير المشاريع");
  });

  test("files: upload with progress, allow-list rejection, delete", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, `${COMPANY}#files`);
    await page
      .getByTestId("attachment-input")
      .setInputFiles({ name: "عرض-سعر.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") });
    await expect(page.getByTestId("attachment-item")).toContainText("عرض-سعر.pdf");
    await expect.poll(() => api.callsTo("POST", "/api/attachments")).toHaveLength(1);

    await page
      .getByTestId("attachment-input")
      .setInputFiles({ name: "setup.exe", mimeType: "application/octet-stream", buffer: Buffer.from("MZ") });
    await expect(page.getByRole("alert").filter({ hasText: "نوع الملف غير مسموح" })).toContainText("pdf");
    await expect(page.getByTestId("attachment-item")).toHaveCount(1);

    await page.getByRole("button", { name: "حذف عرض-سعر.pdf" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "حذف" }).click();
    await expect(page.getByTestId("attachment-item")).toHaveCount(0);
  });

  test("memory tab tolerates a missing module and saves company notes; audit tab shows field changes", async ({
    page,
    api,
    crm,
  }) => {
    loggedIn(api);
    await gotoReady(page, `${COMPANY}#memory`);
    await expect(page.getByText("الذاكرة غير متاحة بعد")).toBeVisible();

    crm.memory = {};
    await reloadReady(page);
    await page.getByRole("button", { name: "إضافة ملاحظة" }).click();
    await page.getByLabel("العنوان").fill("صاحب القرار");
    await page.getByRole("textbox", { name: "النص (Markdown)" }).fill("- **محمد العتيبي** يقرر الاستلام");
    await page.getByRole("button", { name: "حفظ الملاحظة" }).click();
    await expect(page.locator("strong").filter({ hasText: "محمد العتيبي" })).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/companies/c1/memory")[0]?.body).toEqual({
      title: "صاحب القرار",
      body_md: "- **محمد العتيبي** يقرر الاستلام",
    });

    await page.getByRole("tab", { name: "سجل التغييرات" }).click();
    const entry = page.getByTestId("audit-entry").first();
    await expect(entry).toContainText("company.update");
    await expect(entry.getByRole("row", { name: /lifecycle_stage/ })).toContainText("contacted");
  });

  test("unknown company shows the Arabic not-found state", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/companies/nope");
    await expect(page.getByRole("heading", { level: 1, name: "ملف الشركة" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("الشركة غير موجودة");
  });
});
