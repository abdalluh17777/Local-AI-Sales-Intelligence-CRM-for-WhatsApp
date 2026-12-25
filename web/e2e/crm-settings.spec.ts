// settings sections: pipelines, custom fields, tags, backups, import/export, audit log.

import type { Page } from "@playwright/test";

import { expect, gotoReady, loggedIn, test } from "./crm-fixtures";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function uploadWorkbook(page: Page, name = "new-companies.xlsx") {
  await page.getByLabel("ملف Excel بامتداد xlsx").setInputFiles({ name, mimeType: XLSX, buffer: Buffer.from("PK fake workbook") });
}

const stepTitle = (page: Page) => page.getByTestId("import-step-title");

test("import wizard goes through all six steps and commits the chosen mapping, decisions, mode and tag", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/import-export");
  await expect(page.getByRole("heading", { level: 2, name: "الاستيراد والتصدير" })).toBeVisible();
  const rail = page.getByRole("list", { name: "خطوات الاستيراد" });
  await expect(rail.getByRole("listitem")).toHaveCount(6);
  await expect(rail.locator('[aria-current="step"]')).toContainText("رفع الملف");
  await expect(page.getByTestId("import-history-row")).toHaveCount(1);

  // 1 → 2: upload, the analysis moves the wizard to the sheet step with the suggested sheet selected.
  await uploadWorkbook(page);
  await expect(stepTitle(page)).toHaveText("الورقة");
  await expect(rail.locator('[aria-current="step"]')).toContainText("الورقة");
  const companiesSheet = page.getByRole("radio", { name: /الشركات/ });
  await expect(companiesSheet).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "أوراق الملف" })).toContainText("لا يوجد عمود اسم شركة");
  await page.getByRole("button", { name: "التالي", exact: true }).click();

  // 3: header row pre-filled, sample rows shown.
  await expect(stepTitle(page)).toHaveText("صف العناوين");
  await expect(page.getByLabel("رقم صف العناوين")).toHaveValue("1");
  await expect(page.getByRole("table", { name: "عينة من صفوف الورقة" })).toContainText("شركة النخيل");
  await page.getByRole("button", { name: "التالي", exact: true }).click();

  // 4: suggested mapping pre-filled; map the notes column too.
  await expect(stepTitle(page)).toHaveText("ربط الأعمدة");
  await expect(page.getByTestId("mapping-row")).toHaveCount(4);
  await expect(page.getByRole("combobox", { name: "الحقل المقابل للعمود اسم الشركة" })).toContainText("اسم الشركة");
  await expect(page.getByRole("combobox", { name: "الحقل المقابل للعمود ملاحظات" })).toContainText("تجاهل");
  await page.getByRole("combobox", { name: "الحقل المقابل للعمود ملاحظات" }).click();
  await page.getByRole("option", { name: "الموقع" }).click();
  await page.getByRole("button", { name: "التالي", exact: true }).click();

  // 5: preview counts, warnings and duplicates with a decision per row.
  await expect(stepTitle(page)).toHaveText("المعاينة والتحقق");
  await expect(page.getByRole("group", { name: "الصفوف المكتشفة" })).toContainText("3");
  await expect(page.getByRole("group", { name: "مرفوضة" })).toContainText("1");
  await expect(page.getByTestId("warning-row")).toContainText("الصف بلا اسم شركة");
  const dup = page.getByTestId("duplicate-row");
  await expect(dup).toContainText("شركة روافد العمران");
  await expect(dup).toContainText("تطابق محتمل");
  await expect(page.getByRole("combobox", { name: "القرار للصف 3" })).toContainText("تخطي");
  await page.getByRole("combobox", { name: "القرار للصف 3" }).click();
  await page.getByRole("option", { name: "إنشاء جديدة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/imports/im2/preview").length).toBeGreaterThan(0);
  const previewBody = api.callsTo("POST", "/api/imports/im2/preview")[0]?.body as Record<string, unknown>;
  expect(previewBody).toMatchObject({ sheet: "الشركات", header_row: 1, mode: "append" });
  expect(previewBody.mapping).toEqual({ name: "اسم الشركة", city: "المدينة", general_phone: "الهاتف", website: "ملاحظات" });
  await page.getByRole("button", { name: "التالي", exact: true }).click();

  // 6: mode, tag, audit-sheet merge, commit.
  await expect(stepTitle(page)).toHaveText("التنفيذ");
  await page.getByRole("radio", { name: /تحديث وإضافة/ }).check();
  await page.getByLabel("وسم للشركات المستوردة").fill("معرض 2026");
  await expect(page.getByRole("switch", { name: /دمج أوراق التدقيق/ })).toBeChecked();
  await page.getByRole("button", { name: "بدء الاستيراد" }).click();

  const summary = page.getByTestId("import-summary");
  await expect(summary).toContainText("اكتمل الاستيراد");
  await expect(summary).toContainText("data/backups/pre-import-2.zip");
  await expect.poll(() => api.callsTo("POST", "/api/imports/im2/commit").length).toBe(1);
  const body = api.callsTo("POST", "/api/imports/im2/commit")[0]?.body as Record<string, unknown>;
  expect(body).toMatchObject({
    sheet: "الشركات",
    header_row: 1,
    mode: "update_and_append",
    decisions: { "3": "create" },
    tag: "معرض 2026",
    merge_audit_sheets: true,
  });
  expect(body.mapping).toMatchObject({ name: "اسم الشركة", city: "المدينة", general_phone: "الهاتف" });
  await expect(page.getByTestId("import-history-row")).toHaveCount(2);

  await page.getByRole("button", { name: "استيراد ملف آخر" }).click();
  await expect(stepTitle(page)).toHaveText("رفع الملف");
});

test("import step 4 blocks the next step until a column is mapped to the company name", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/import-export");
  // A non-xlsx file is refused in the browser, without an upload.
  await page.getByLabel("ملف Excel بامتداد xlsx").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from("a,b") });
  await expect(page.getByRole("alert")).toContainText("الملف يجب أن يكون ملف Excel بامتداد xlsx");
  expect(api.callsTo("POST", "/api/imports/upload")).toHaveLength(0);

  await uploadWorkbook(page);
  await page.getByRole("button", { name: "التالي", exact: true }).click();
  await page.getByRole("button", { name: "التالي", exact: true }).click();
  await expect(stepTitle(page)).toHaveText("ربط الأعمدة");

  await page.getByRole("combobox", { name: "الحقل المقابل للعمود اسم الشركة" }).click();
  await page.getByRole("option", { name: "تجاهل" }).click();
  await page.getByRole("button", { name: "التالي", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("اربط عموداً بحقل «اسم الشركة» قبل المتابعة.");
  await expect(stepTitle(page)).toHaveText("ربط الأعمدة");
  expect(api.callsTo("POST", "/api/imports/im2/preview")).toHaveLength(0);

  // Mapping it again unblocks the step.
  await page.getByRole("combobox", { name: "الحقل المقابل للعمود اسم الشركة" }).click();
  await page.getByRole("option", { name: /اسم الشركة/ }).click();
  await page.getByRole("button", { name: "التالي", exact: true }).click();
  await expect(stepTitle(page)).toHaveText("المعاينة والتحقق");
  await expect(page.getByTestId("duplicate-row")).toHaveCount(1);
});

test("exports offer Excel/CSV downloads with an optional research-columns toggle", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/import-export");
  const csv = page.getByRole("link", { name: "الشركات (CSV)" });
  await expect(csv).toHaveAttribute("href", "/api/exports/companies.csv");
  await expect(page.getByRole("link", { name: "جهات الاتصال (Excel)" })).toHaveAttribute("href", "/api/exports/contacts.xlsx");
  await page.getByRole("switch", { name: /تضمين حقول البحث/ }).click();
  await expect(csv).toHaveAttribute("href", "/api/exports/companies.csv?research=1");
  await expect(page.getByRole("link", { name: "الشركات (Excel)" })).toHaveAttribute("href", "/api/exports/companies.xlsx?research=1");
});

test("backups: list, create now shows the new row, and the backup schedule saves with defaults", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/backup");
  await expect(page.getByRole("heading", { level: 2, name: "النسخ الاحتياطي" })).toBeVisible();
  const rows = page.getByTestId("backup-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("salesai-2026-10-03-0230.zip");
  await expect(rows.first()).toContainText("5.0 م.ب");
  await expect(rows.first()).toContainText("ليلية تلقائية");
  await expect(page.getByRole("link", { name: "تنزيل salesai-2026-10-03-0230.zip" })).toHaveAttribute(
    "href",
    "/api/backups/salesai-2026-10-03-0230.zip/download",
  );

  await page.getByRole("button", { name: "إنشاء نسخة الآن" }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("salesai-manual-3.zip");
  await expect(rows.first()).toContainText("جديدة");
  await expect.poll(() => api.callsTo("POST", "/api/backups")[0]?.body).toEqual({ reason: "manual" });

  // Schedule card: defaults when the setting is missing, then save.
  const card = page.getByTestId("settings-backup");
  await expect(card.getByLabel("موعد النسخة الليلية")).toHaveValue("02:00");
  await expect(card.getByLabel("عدد النسخ المحفوظة")).toHaveValue("30");
  await expect(card.getByLabel("مجلد النسخة الإضافية")).toHaveValue("");
  await card.getByLabel("عدد النسخ المحفوظة").fill("14");
  await card.getByLabel("مجلد النسخة الإضافية").fill("D:\\salesai-backups");
  await card.getByRole("button", { name: "حفظ" }).click();
  await expect(card.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => api.callsTo("PUT", "/api/settings/backup")[0]?.body).toEqual({
    value: { nightly_at: "02:00", keep: 14, mirror_path: "D:\\salesai-backups", mirror_include_auth: false },
  });
});

test("restore needs RESTORE typed exactly, then shows the API's instructions and steps", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/backup");
  await page.getByRole("button", { name: "استعادة salesai-2026-10-02-0230.zip" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("ماذا سيحدث؟");
  await expect(dialog).toContainText("salesai-2026-10-02-0230.zip");
  const confirm = dialog.getByRole("button", { name: "تجهيز الاستعادة" });
  const input = dialog.getByLabel("اكتب RESTORE للتأكيد");
  await expect(confirm).toBeDisabled();
  await input.fill("restore");
  await expect(confirm).toBeDisabled();
  await input.fill("RESTORE ");
  await expect(confirm).toBeDisabled();
  await input.fill("RESTORE");
  await expect(confirm).toBeEnabled();
  await confirm.click();

  const result = page.getByTestId("restore-result");
  await expect(result).toContainText("تم تجهيز الاستعادة");
  await expect(result).toContainText("أوقف النظام ثم شغّله من جديد لإكمال الاستعادة.");
  await expect(result.getByRole("listitem")).toHaveText(["أغلق نافذة النظام", "شغّل START_CRM.bat"]);
  await expect(result).toContainText("data/backups/before-restore.zip");
  await expect(result).toContainText("سليمة (ok)");
  await expect.poll(() => api.callsTo("POST", "/api/backups/salesai-2026-10-02-0230.zip/restore")).toHaveLength(1);
  const calls = api.callsTo("POST", "/api/backups/salesai-2026-10-02-0230.zip/restore");
  expect(calls[0]?.body).toEqual({ confirm: "RESTORE" });
  await result.getByRole("button", { name: "تم" }).click();
  await expect(dialog).toBeHidden();
});

test("audit log opens a before/after diff with the changed keys marked", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/audit");
  const table = page.getByRole("table", { name: "سجل التدقيق" });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table).toContainText("company.update");
  await expect(table).toContainText("شركة");

  await page.getByRole("button", { name: /عرض تغييرات company\.update/ }).click();
  const drawer = page.getByTestId("audit-diff");
  await expect(drawer).toContainText("تفاصيل التعديل");
  await expect(drawer.getByTestId("diff-count")).toHaveText("3 حقول تغيّرت");
  const stage = drawer.getByTestId("diff-row").filter({ hasText: "lifecycle_stage" });
  await expect(stage).toHaveAttribute("data-kind", "changed");
  await expect(stage).toContainText("تغيّرت");
  await expect(stage.getByTestId("diff-before")).toContainText('"lead"');
  await expect(stage.getByTestId("diff-after")).toContainText('"contacted"');
  await expect(stage.getByTestId("diff-before").locator("pre")).toHaveAttribute("dir", "ltr");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  // A create entry: every key is new (row click opens the viewer too).
  await table.locator("tbody tr").filter({ hasText: "contact.create" }).click();
  await expect(drawer.getByTestId("diff-row")).toHaveCount(2);
  await expect(drawer.getByTestId("diff-row").first()).toHaveAttribute("data-kind", "added");
  await expect(drawer.getByTestId("diff-row").first()).toContainText("أُضيفت");
});

test("audit filters send entity_type, actor and action (with *) to the API; dates filter the loaded page", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/audit");
  const rows = page.getByRole("table", { name: "سجل التدقيق" }).locator("tbody tr");
  await expect(rows).toHaveCount(3);

  await page.getByLabel("نوع السجل", { exact: true }).click();
  await page.getByRole("option", { name: "جهة اتصال" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("contact.create");
  await expect.poll(() => api.callsTo("GET", "/api/audit").some((c) => c.search.get("entity_type") === "contact")).toBe(true);

  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await expect(rows).toHaveCount(3);
  await page.getByLabel("الإجراء", { exact: true }).fill("company.*");
  await expect(rows).toHaveCount(1);
  await expect.poll(() => api.callsTo("GET", "/api/audit").some((c) => c.search.get("action") === "company.*")).toBe(true);

  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await page.getByLabel("المستخدم", { exact: true }).click();
  await page.getByRole("option", { name: "سارة" }).click();
  await expect(rows).toHaveCount(1);
  await expect.poll(() => api.callsTo("GET", "/api/audit").some((c) => c.search.get("actor_user_id") === "2")).toBe(true);

  // Date range: client-side on the loaded page, with the hint.
  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await expect(rows).toHaveCount(3);
  await expect(page.getByText("تصفية التاريخ تُطبَّق على الصفحة المحمّلة فقط")).toBeVisible();
  await page.getByLabel("من تاريخ").fill("2030-01-01");
  await expect(page.getByText("لا توجد إدخالات مطابقة")).toBeVisible();
  expect(api.callsTo("GET", "/api/audit").every((c) => !c.search.has("from") && !c.search.has("date_from"))).toBe(true);
});

test("pipeline stages: move buttons reorder (stage_ids), flags are exclusive, and 409 on delete shows the message", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/pipelines");
  await expect(page.getByRole("heading", { level: 2, name: "خطوط المبيعات" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "مراحل «المبيعات الرئيسية»" })).toBeVisible();
  await expect(page.getByTestId("stage-row")).toHaveCount(6);
  await expect(page.getByLabel("اسم المرحلة 1", { exact: true })).toHaveValue("تأهيل");

  await page.getByRole("button", { name: "تحريك لأسفل: تأهيل" }).click();
  await expect(page.getByLabel("اسم المرحلة 1", { exact: true })).toHaveValue("عرض توضيحي");
  await expect(page.getByLabel("اسم المرحلة 2", { exact: true })).toHaveValue("تأهيل");
  await expect(page.getByRole("button", { name: "تحريك لأسفل: تأهيل" })).toBeFocused();
  await expect(page.getByText("تم حفظ الترتيب")).toBeVisible();
  await expect.poll(() => api.callsTo("POST", "/api/pipelines/pl1/stages/reorder")[0]?.body).toEqual({
    stage_ids: ["s2", "s1", "s3", "s4", "s5", "s6"],
  });
  await page.getByRole("button", { name: "تحريك لأعلى: مفقودة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/pipelines/pl1/stages/reorder")[1]?.body).toEqual({
    stage_ids: ["s2", "s1", "s3", "s4", "s6", "s5"],
  });

  // Won/lost are mutually exclusive; the PATCH carries both flags.
  const won4 = page.getByRole("checkbox", { name: "المرحلة 4 مرحلة فوز" });
  const lost4 = page.getByRole("checkbox", { name: "المرحلة 4 مرحلة خسارة" });
  await lost4.click();
  await won4.click();
  await expect(won4).toBeChecked();
  await expect(lost4).not.toBeChecked();
  await page.getByLabel("احتمال الإغلاق للمرحلة 4 (%)").fill("90");
  await page.getByRole("button", { name: "حفظ المرحلة تفاوض" }).click();
  await expect.poll(() => api.callsTo("PATCH", "/api/pipelines/pl1/stages/s4")[0]?.body).toEqual({
    probability: 90,
    is_won: true,
    is_lost: false,
  });

  // s1 has a deal: the API answers 409 and its Arabic message is shown.
  await page.getByRole("button", { name: "حذف المرحلة تأهيل" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "حذف", exact: true }).click();
  await expect(page.getByText("لا يمكن حذف مرحلة تحتوي على صفقات")).toBeVisible();
  await expect(page.getByTestId("stage-row")).toHaveCount(6);
});

test("pipelines: create (default stages), add a stage, make default, delete", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/pipelines");
  await page.getByRole("button", { name: "خط مبيعات جديد" }).click();
  await page.getByRole("dialog").getByLabel("اسم خط المبيعات").fill("مبيعات المشاريع");
  await page.getByRole("dialog").getByRole("button", { name: "إنشاء" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/pipelines")[0]?.body).toEqual({ name: "مبيعات المشاريع", is_default: false });
  await expect(page.getByRole("heading", { name: "مراحل «مبيعات المشاريع»" })).toBeVisible();
  await expect(page.getByTestId("stage-row")).toHaveCount(9);

  await page.getByLabel("اسم المرحلة الجديدة").fill("زيارة موقع");
  await page.getByLabel("احتمال الإغلاق (%)").fill("50");
  await page.getByRole("button", { name: "إضافة مرحلة" }).click();
  await expect(page.getByTestId("stage-row")).toHaveCount(10);
  await expect(page.getByLabel("اسم المرحلة 8", { exact: true })).toHaveValue("زيارة موقع");

  await page.getByRole("button", { name: "تعيين «مبيعات المشاريع» كخط افتراضي" }).click();
  await expect.poll(() => api.callsTo("PATCH", /\/api\/pipelines\/pl\d+$/)[0]?.body).toEqual({ is_default: true });
  await expect(page.getByTestId("pipeline-row").filter({ hasText: "مبيعات المشاريع" })).toContainText("افتراضي");

  await page.getByRole("button", { name: "حذف «مبيعات المشاريع»" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "حذف", exact: true }).click();
  await expect(page.getByTestId("pipeline-row")).toHaveCount(1);
  await expect.poll(() => api.callsTo("DELETE", /\/api\/pipelines\/pl\d+$/)).toHaveLength(1);
});

test("custom field create: select type with ordered options sends the right body", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/fields");
  await expect(page.getByRole("tab", { name: "الشركات" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("field-row")).toHaveCount(1);
  await expect(page.getByTestId("field-row")).toContainText("crm_segment");

  await page.getByRole("button", { name: "حقل جديد" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("الاسم الظاهر").fill("حجم المشاريع");
  await dialog.getByLabel("المفتاح (بالإنجليزية)").fill("Project Size");
  await dialog.getByRole("combobox", { name: "نوع الحقل" }).click();
  await page.getByRole("option", { name: "اختيار من قائمة" }).click();
  await dialog.getByRole("button", { name: "إضافة الحقل" }).click();
  await expect(dialog.getByText("المفتاح غير صالح")).toBeVisible();
  await expect(dialog.getByText("أضف خياراً واحداً على الأقل")).toBeVisible();
  expect(api.callsTo("POST", "/api/custom-fields")).toHaveLength(0);

  await dialog.getByLabel("المفتاح (بالإنجليزية)").fill("project_size");
  const option = dialog.getByLabel("خيار جديد");
  await option.fill("صغير");
  await option.press("Enter");
  await option.fill("متوسط");
  await dialog.getByRole("button", { name: "إضافة خيار" }).click();
  await option.fill("كبير");
  await option.press("Enter");
  await dialog.getByRole("button", { name: "تحريك الخيار كبير لأعلى" }).click();
  await expect(dialog.getByTestId("field-options").getByRole("listitem")).toHaveText([/صغير/, /كبير/, /متوسط/]);
  await dialog.getByRole("switch", { name: /حقل إلزامي/ }).click();
  await dialog.getByRole("button", { name: "إضافة الحقل" }).click();

  await expect(dialog).toBeHidden();
  await expect.poll(() => api.callsTo("POST", "/api/custom-fields")[0]?.body).toEqual({
    entity_type: "company",
    key: "project_size",
    label_ar: "حجم المشاريع",
    type: "select",
    options: ["صغير", "كبير", "متوسط"],
    is_required: true,
    order: 1,
  });
  await expect(page.getByTestId("field-row")).toHaveCount(2);
  await expect(page.getByTestId("field-row").nth(1)).toContainText("حجم المشاريع");

  await page.getByRole("tab", { name: "الصفقات" }).click();
  await expect(page.getByText("لا توجد حقول مخصصة لهذا النوع")).toBeVisible();
});

test("tags: create with a palette colour, then delete with confirmation", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/tags");
  const rows = page.getByTestId("tag-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "الحملة الأولى" })).toContainText("3 سجلات");

  await page.getByRole("button", { name: "وسم جديد" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("اسم الوسم").fill("عملاء الرياض");
  await dialog.getByRole("radio", { name: "أزرق" }).check();
  await expect(dialog).toContainText("#1d4ed8");
  await dialog.getByRole("button", { name: "إنشاء الوسم" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => api.callsTo("POST", "/api/tags")[0]?.body).toEqual({ name: "عملاء الرياض", color: "#1d4ed8" });
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "عملاء الرياض" })).toContainText("#1d4ed8");

  await page.getByRole("button", { name: "حذف عملاء الرياض" }).click();
  await expect(page.getByRole("dialog")).toContainText("حذف الوسم «عملاء الرياض»؟");
  await page.getByRole("dialog").getByRole("button", { name: "حذف", exact: true }).click();
  await expect(rows).toHaveCount(3);
  await expect.poll(() => api.callsTo("DELETE", /\/api\/tags\/t\d+$/)).toHaveLength(1);
});

test("non-admins get read-only sections and the admin notice", async ({ page, api }) => {
  loggedIn(api);
  api.state.user = { ...api.state.user, role: "operator" };

  await gotoReady(page, "/settings/audit");
  await expect(page.getByText("يتطلب تعديل هذا القسم صلاحية مدير النظام.")).toBeVisible();
  await expect(page.getByRole("table", { name: "سجل التدقيق" })).toHaveCount(0);

  await gotoReady(page, "/settings/pipelines");
  await expect(page.getByTestId("stage-row")).toHaveCount(6);
  await expect(page.getByRole("button", { name: /تحريك لأسفل/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "خط مبيعات جديد" })).toHaveCount(0);

  await gotoReady(page, "/settings/backup");
  await expect(page.getByTestId("settings-backup").getByLabel("موعد النسخة الليلية")).toBeDisabled(); // loaded, read-only
  await expect(page.getByRole("button", { name: "إنشاء نسخة الآن" })).toHaveCount(0);
  expect(api.callsTo("GET", "/api/backups")).toHaveLength(0);

  await gotoReady(page, "/settings/fields");
  await expect(page.getByTestId("field-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "حقل جديد" })).toHaveCount(0);
});
