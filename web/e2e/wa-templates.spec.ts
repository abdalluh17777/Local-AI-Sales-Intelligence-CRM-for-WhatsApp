import { expect, gotoReady, lastCall, loggedIn, test, type Rec } from "./wa-fixtures";

const T1_BODY =
  "السلام عليكم {{contact.honorific}} {{contact.first_name}}، {معك|أنا} {{sender.sender_name}} من {{sender.company}}.\n{{ai_hook}}\nهل يناسبكم أن أرسل نبذة قصيرة؟";
const T3_BODY = "{{contact.honorific}} {{contact.first_name}}، أتابع معكم رسالتي السابقة بخصوص {{company.name}}.";

test("templates list shows performance columns, filters by purpose on the server and toggles active", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates");
  await expect(page.getByRole("heading", { level: 1, name: "القوالب" })).toBeVisible();
  const table = page.getByRole("table", { name: "قائمة القوالب" });
  await expect(table.getByRole("row")).toHaveCount(5);

  const t1 = table.getByRole("row").filter({ hasText: "افتتاحية ريحان" });
  await expect(t1.locator('[data-col="sent"]')).toHaveText("40");
  await expect(t1.locator('[data-col="replied"]')).toHaveText("9");
  await expect(t1.locator('[data-col="rate"]')).toContainText("22.5");
  await expect(t1.locator('[data-col="variants"]')).toHaveText("2");
  await expect(t1.locator('[data-purpose="opening"]')).toHaveText("افتتاحية");
  await expect(t1.getByText("A1", { exact: true })).toBeVisible();

  // Purpose goes to the server.
  await page.getByTestId("filter-purpose").click();
  await page.getByRole("option", { name: "متابعة" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/templates")?.search.get("purpose")).toBe("followup");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("link", { name: "متابعة بعد 3 أيام" })).toBeVisible();

  // The audience class filters the current page (no API parameter).
  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await expect(table.getByRole("row")).toHaveCount(5);
  await page.getByTestId("filter-class").click();
  await page.getByRole("option", { name: "A1", exact: true }).click();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("link", { name: "افتتاحية ريحان" })).toBeVisible();
  expect(lastCall(api, "GET", "/api/templates")?.search.has("class")).toBe(false);
  expect(lastCall(api, "GET", "/api/templates")?.search.has("audience_class")).toBe(false);

  // Active switch → PATCH is_active.
  const toggle = page.getByRole("switch", { name: "تفعيل القالب «افتتاحية ريحان»" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/templates/t1")?.body).toEqual({ is_active: false });
  await expect(toggle).not.toBeChecked();

  // Search box is the page search (`/`) and is sent as q.
  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("Slash");
  await expect(page.getByRole("searchbox", { name: "بحث في القوالب" })).toBeFocused();
  await page.keyboard.type("رد");
  await expect.poll(() => lastCall(api, "GET", "/api/templates")?.search.get("q")).toBe("رد");
  await expect(table.getByRole("row")).toHaveCount(3);

  // `n` opens a new template.
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("n");
  await expect(page).toHaveURL(/\/templates\/new$/);
});

test("editor: variable chips insert at the cursor; live validation reports unknown variables and links", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/new");
  await expect(page.getByRole("heading", { level: 1, name: "قالب جديد" })).toBeVisible();
  await expect(page.getByTestId("preview-save-first")).toContainText("احفظ القالب أولاً لمعاينته على شركة حقيقية");

  const body = page.getByTestId("template-body");
  await body.fill("مرحباً  بكم");
  await body.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(7, 7);
  });
  await page.getByRole("button", { name: /\{\{company\.name\}\}/ }).click();
  await expect(body).toHaveValue("مرحباً {{company.name}} بكم");
  // The cursor stays after the inserted variable: the condition helper goes right there.
  await page.getByRole("button", { name: "شرط", exact: true }).click();
  await expect(body).toHaveValue("مرحباً {{company.name}}{% if contact.first_name %}{% endif %} بكم");
  // Spin helper wraps the selection.
  await body.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(0, 6);
  });
  await page.getByRole("button", { name: "بدائل", exact: true }).click();
  await expect(body).toHaveValue("{مرحباً|} {{company.name}}{% if contact.first_name %}{% endif %} بكم");
  await expect(page.getByTestId("validation")).toContainText("لا أخطاء في الصياغة");
  await expect(page.getByTestId("detected-variables")).toContainText("company.name");

  const bad = "السلام عليكم {{company.foo}} https://memar.example";
  await body.fill(bad);
  await expect(page.getByTestId("validation-errors")).toContainText("متغير غير معروف: company.foo");
  await expect.poll(() => lastCall(api, "POST", "/api/templates/validate")?.body).toEqual({ body: bad });
  // Opening templates must not contain links.
  await expect(page.getByTestId("link-warning")).toContainText("يجب ألا تحتوي روابط");
  await expect(page.getByTestId("char-count")).toContainText(String(bad.length));

  await page.getByTestId("template-purpose").click();
  await page.getByRole("option", { name: "متابعة" }).click();
  await expect(page.getByTestId("link-warning")).toHaveText("يحتوي النص على رابط");
});

test("preview renders the unsaved body on a real company, with missing variables, seed, contact and variant", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/t1");
  await expect(page.getByRole("heading", { level: 1, name: "افتتاحية ريحان" })).toBeVisible();
  await expect(page.getByTestId("template-body")).toHaveValue(T1_BODY);

  await page.getByTestId("preview-company").click();
  await page.getByPlaceholder("ابحث عن شركة بالاسم…").fill("ريحان");
  await page.getByRole("option", { name: /شركة ريحان العقارية/ }).click();

  // {{ai_hook}} has no value in a preview: reported as missing, no text.
  await expect(page.getByTestId("preview-missing")).toContainText("ai_hook");
  await expect(page.getByTestId("preview-no-text")).toBeVisible();
  await expect
    .poll(() => lastCall(api, "POST", "/api/templates/t1/preview")?.body)
    .toEqual({ company_id: "42", contact_id: null, seed: 1, variant_id: null, body: T1_BODY });

  // The unsaved body is what gets previewed.
  const body = page.getByTestId("template-body");
  await body.fill("السلام عليكم {{contact.honorific}} {{contact.first_name}}، {معك|أنا} {{sender.sender_name}} من {{sender.company}}.");
  await expect(page.getByTestId("preview-text")).toHaveText("السلام عليكم الأستاذ محمد، أنا عبدالله من معمار.");
  await expect(page.getByTestId("preview-missing")).toHaveCount(0);
  await page.getByRole("button", { name: "بذرة أخرى" }).click();
  await expect(page.getByTestId("preview-text")).toHaveText("السلام عليكم الأستاذ محمد، معك عبدالله من معمار.");
  await expect(page.getByTestId("preview-length")).toContainText("48");

  await page.getByTestId("preview-contact").click();
  await page.getByRole("option", { name: "محمد العتيبي — مدير المشاريع" }).click();
  await expect.poll(() => (lastCall(api, "POST", "/api/templates/t1/preview")?.body as Rec | undefined)?.contact_id).toBe("9");

  await page.getByTestId("preview-variant").click();
  await page.getByRole("option", { name: "النسخة B" }).click();
  await expect(page.getByTestId("preview-text")).toHaveText("مرحباً محمد، معك عبدالله…");
  await expect.poll(() => (lastCall(api, "POST", "/api/templates/t1/preview")?.body as Rec | undefined)?.variant_id).toBe("v2");
  const last = lastCall(api, "POST", "/api/templates/t1/preview")?.body as Rec;
  expect(last).not.toHaveProperty("body");
});

test("variants: per-variant stats, weight edit, add and delete", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/t1");
  const panel = page.getByTestId("variants-panel");
  const a = panel.locator('[data-variant-id="v1"]');
  await expect(panel.getByTestId("variant-row")).toHaveCount(2);
  await expect(a.getByTestId("variant-sent")).toHaveText("25");
  await expect(a.getByTestId("variant-replied")).toHaveText("7");
  await expect(a.getByTestId("variant-rate")).toContainText("28");

  const weight = a.getByRole("spinbutton", { name: "الوزن — النسخة A" });
  await expect(weight).toHaveValue("2");
  await weight.fill("3");
  await a.getByRole("button", { name: "حفظ", exact: true }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/templates/t1/variants/v1")?.body).toEqual({ weight: 3 });
  await expect(panel.locator('[data-variant-id="v1"]').getByRole("spinbutton", { name: "الوزن — النسخة A" })).toHaveValue("3");

  await panel.getByRole("button", { name: "إضافة نسخة" }).click();
  const form = panel.getByTestId("new-variant");
  await form.getByLabel("نص النسخة").fill("أهلاً {{contact.first_name}}، هل يناسبكم اتصال قصير هذا الأسبوع؟");
  await form.getByLabel("الوزن").fill("2");
  await form.getByRole("button", { name: "حفظ النسخة" }).click();
  await expect
    .poll(() => lastCall(api, "POST", "/api/templates/t1/variants")?.body)
    .toEqual({ label: null, body: "أهلاً {{contact.first_name}}، هل يناسبكم اتصال قصير هذا الأسبوع؟", weight: 2 });
  await expect(panel.getByTestId("variant-row")).toHaveCount(3);
  await expect(form).toBeHidden();

  const b = panel.locator('[data-variant-id="v2"]');
  await b.getByRole("button", { name: "حذف النسخة" }).click();
  const dialog = page.getByRole("dialog", { name: "حذف النسخة B؟" });
  await dialog.getByRole("button", { name: "حذف النسخة" }).click();
  await expect.poll(() => api.callsTo("DELETE", "/api/templates/t1/variants/v2").length).toBe(1);
  await expect(panel.getByTestId("variant-row")).toHaveCount(2);
});

test("proofread: the diff is shown and accepting replaces the body, which then saves", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/t3");
  const body = page.getByTestId("template-body");
  await expect(body).toHaveValue(T3_BODY);
  const text = "{{contact.honorific}} {{contact.first_name}}، نرسل لكم الاسعار اليوم.";
  await body.fill(text);
  await expect(page.getByTestId("validation")).toContainText("لا أخطاء في الصياغة");
  await page.getByRole("button", { name: "تدقيق لغوي" }).click();

  const panel = page.getByTestId("proofread-panel");
  await expect(panel.getByTestId("proofread-diff").locator("del")).toHaveText("الاسعار");
  await expect(panel.getByTestId("proofread-diff").locator("ins")).toHaveText("الأسعار");
  await expect(panel.getByTestId("proofread-changes")).toContainText("همزة القطع");
  await expect.poll(() => lastCall(api, "POST", "/api/ai/proofread")?.body).toEqual({
    text,
    placeholders: ["{{contact.honorific}}", "{{contact.first_name}}"],
    purpose: "followup",
  });

  await panel.getByRole("button", { name: "اعتماد التصحيح" }).click();
  const fixed = "{{contact.honorific}} {{contact.first_name}}، نرسل لكم الأسعار اليوم.";
  await expect(body).toHaveValue(fixed);
  await expect(panel).toBeHidden();

  await expect(page.getByTestId("unsaved")).toBeVisible();
  await page.getByTestId("save-template").click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/templates/t3")?.body).toEqual({ body: fixed });
  await expect(page.getByTestId("unsaved")).toBeHidden();
});

test("generate variants: AI cards add a variant or replace the body; a model failure offers a retry", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/t3");
  await page.getByRole("button", { name: "توليد نسخ بديلة" }).click();
  const cards = page.getByTestId("ai-variant");
  await expect(cards).toHaveCount(3);
  await expect.poll(() => lastCall(api, "POST", "/api/ai/template-variants")?.body).toEqual({ template_id: "t3", purpose: "followup" });
  await expect(cards.nth(0).getByTestId("ai-variant-body")).toHaveText(`${T3_BODY} (1)`);
  await expect(cards.nth(0)).toContainText("نسخة A أقصر");

  await cards.nth(0).getByRole("button", { name: "إضافة كنسخة" }).click();
  await expect.poll(() => lastCall(api, "POST", "/api/templates/t3/variants")?.body).toEqual({ body: `${T3_BODY} (1)`, weight: 1 });
  await expect(cards.nth(0).getByRole("button", { name: "أُضيفت كنسخة" })).toBeDisabled();
  await expect(page.getByTestId("variants-panel").getByTestId("variant-row")).toHaveCount(1);

  await cards.nth(1).getByRole("button", { name: "استخدام كنص أساسي" }).click();
  await expect(page.getByTestId("template-body")).toHaveValue(`${T3_BODY} (2)`);

  wa.ai = "unavailable";
  await page.getByRole("button", { name: "توليد نسخ بديلة" }).click();
  await expect(page.getByText("الذكاء الاصطناعي غير متاح الآن")).toBeVisible();
  await expect(page.getByText("النموذج لا يستجيب الآن، أعد المحاولة بعد قليل")).toBeVisible();
  await expect(cards).toHaveCount(0);

  wa.ai = "ok";
  await page.getByRole("button", { name: "إعادة المحاولة" }).click();
  await expect(cards).toHaveCount(3);
  // The body on screen is unsaved now, so it is sent instead of the template id.
  await expect.poll(() => lastCall(api, "POST", "/api/ai/template-variants")?.body).toEqual({ body: `${T3_BODY} (2)`, purpose: "followup" });
});

test("a new template is saved once the server's validation errors are fixed", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/new");
  await page.getByTestId("save-template").click();
  await expect(page.getByText("اكتب اسماً للقالب", { exact: true })).toBeVisible();
  await expect(page.getByText("اكتب نص القالب", { exact: true })).toBeVisible();
  expect(api.callsTo("POST", "/api/templates")).toHaveLength(0);

  await page.getByLabel("اسم القالب").fill("قيمة مضافة: دراسة حالة");
  await page.getByTestId("template-purpose").click();
  await page.getByRole("option", { name: "قيمة مضافة" }).click();
  await page.getByTestId("template-class").click();
  await page.getByRole("option", { name: "A2", exact: true }).click();
  const body = page.getByTestId("template-body");
  await body.fill("أهلاً {{contact.first_name}}، {{company.foo}}");
  await page.getByTestId("save-template").click();
  await expect(page.getByTestId("save-error")).toContainText("القالب غير صالح");
  await expect(page.getByTestId("save-error")).toContainText("متغير غير معروف: company.foo");

  const good = "أهلاً {{contact.first_name}}، أرسل لكم دراسة حالة لمشروع مشابه في {{company.city}}.";
  await body.fill(good);
  await page.getByTestId("save-template").click();
  await expect(page).toHaveURL(/\/templates\/t\d+$/);
  await expect.poll(() => lastCall(api, "POST", "/api/templates")?.body).toEqual({
    name: "قيمة مضافة: دراسة حالة",
    body: good,
    channel: "whatsapp",
    purpose: "value",
    audience_class: "A2",
    requires_ai_hook: false,
    is_active: true,
  });
  await expect(page.getByRole("heading", { level: 1, name: "قيمة مضافة: دراسة حالة" })).toBeVisible();
  await expect(page.getByTestId("preview-company")).toBeVisible();
  await expect(page.getByTestId("variants-panel")).toBeVisible();
  await expect(page.getByTestId("unsaved")).toBeHidden();
});

test("delete: a template in use shows the 409 message, an unused one is removed; the editor fits 390 px", async ({ page, api }) => {
  loggedIn(api);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/templates/t1");
  await expect(page.getByRole("heading", { level: 1, name: "افتتاحية ريحان" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "حذف القالب" }).click();
  let dialog = page.getByRole("dialog", { name: "حذف هذا القالب؟" });
  await dialog.getByRole("button", { name: "حذف القالب" }).click();
  await expect(dialog.getByTestId("delete-error")).toHaveText("القالب مستخدم في حملة أو تسلسل");
  await dialog.getByRole("button", { name: "إلغاء" }).click();
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoReady(page, "/templates/t2");
  await page.getByRole("button", { name: "حذف القالب" }).click();
  dialog = page.getByRole("dialog", { name: "حذف هذا القالب؟" });
  await dialog.getByRole("button", { name: "حذف القالب" }).click();
  await expect(page).toHaveURL(/\/templates$/);
  await expect(page.getByRole("table", { name: "قائمة القوالب" }).getByRole("row")).toHaveCount(4);
  await expect(page.getByRole("link", { name: "رد سريع: إرسال العرض" })).toHaveCount(0);
});
