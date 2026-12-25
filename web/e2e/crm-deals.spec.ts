// Deals: Kanban (columns, drag with pointer and keyboard, «نقل إلى…» with the lost reason), filters, table view
// with server-side sort, forecast, deal page (plan → value auto-fill, won/lost), quotes (editor, preview, PDF) and
// the create drawer.

import type { Page } from "@playwright/test";

import { closePopover, expect, gotoReady, loggedIn, test, type MockApi, type Rec } from "./crm-fixtures";

// Tracing snapshots try to evaluate inside the script-less sandboxed quote preview frame, which Chromium reports as a
// console error (the app never runs script there), so this file runs without traces; failures still screenshot.
test.use({ trace: "off" });

const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const card = (page: Page, id: string) => page.locator(`[data-testid="deal-card"][data-deal-id="${id}"]`);

async function lastCall(api: MockApi, method: string, path: string) {
  await expect.poll(() => api.callsTo(method, path).length, { message: `${method} ${path}` }).toBeGreaterThan(0);
  const calls = api.callsTo(method, path);
  return calls[calls.length - 1];
}

function quote(id: string, number: string, extra: Rec = {}): Rec {
  return {
    id,
    deal_id: "d1",
    number,
    status: "draft",
    is_expired: false,
    items: [{ description: "اشتراك معمار — الباقة الاحترافية (سنوي)", qty: 1, unit_price_sar: 30000, line_total_sar: 30000 }],
    totals: { subtotal_sar: 30000, net_sar: 30000, vat_rate: 0.15, vat_sar: 4500, total_sar: 34500, prices_include_vat: false, currency: "SAR" },
    notes: null,
    valid_days: 30,
    issued_on: "2026-10-03",
    valid_until: "2026-11-02",
    pdf_path: null,
    pdf_attachment_id: null,
    created_at: "2026-10-03T08:00:00Z",
    updated_at: "2026-10-03T08:00:00Z",
    created_by: "1",
    ...extra,
  };
}

test("Kanban: a column per stage with count and SAR total, won/lost marked, forecast card", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals");
  await expect(page.getByRole("heading", { level: 1, name: "الصفقات" })).toBeVisible();
  await expect(page.getByTestId("board-column")).toHaveCount(6);

  const qualify = column(page, "تأهيل");
  await expect(qualify.getByTestId("column-count")).toHaveText("1");
  await expect(qualify.getByTestId("column-total")).toHaveText("30,000 ر.س");
  await expect(column(page, "عرض توضيحي").getByTestId("column-total")).toHaveText("15,000 ر.س");
  await expect(column(page, "تفاوض").getByTestId("column-count")).toHaveText("0");
  await expect(column(page, "مكسوبة").getByText("مرحلة كسب")).toBeVisible();
  await expect(column(page, "مفقودة").getByText("مرحلة خسارة")).toBeVisible();

  // The board scrolls sideways inside itself; the page never does (RTL overflow would grow to the left).
  const board = page.getByTestId("deal-board");
  expect(await board.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  const d1 = card(page, "d1");
  await expect(d1.getByRole("link", { name: "شركة باحة المشاريع للتطوير العقاري" })).toHaveAttribute("href", "/deals/d1");
  await expect(d1).toContainText("الاحترافية");
  await expect(d1).toContainText("10%");
  await expect(d1.getByRole("img", { name: "المالك: عبدالله" })).toHaveText("عب");

  const forecast = page.getByTestId("forecast-card");
  await expect(forecast.getByTestId("forecast-month")).toHaveCount(3);
  await expect(forecast.getByRole("rowheader", { name: "نوفمبر 2026" })).toBeVisible();
  await expect(forecast.getByTestId("forecast-total")).toContainText("75,000 ر.س");
  expect((await lastCall(api, "GET", "/api/deals/forecast"))?.search.get("months")).toBe("3");

  // Filters live in the URL and reach the board request.
  await page.getByRole("button", { name: "الخطة" }).click();
  await page.getByRole("option", { name: "الأساسية" }).click();
  await closePopover(page);
  await expect(page).toHaveURL(/plan=basic/);
  await expect.poll(() => api.callsTo("GET", "/api/deals/board").some((c) => c.search.getAll("plan").includes("basic"))).toBe(true);
  await expect(page.getByTestId("deal-card")).toHaveCount(1);
  await expect(card(page, "d2")).toBeVisible();
});

test("dragging a card from تأهيل to عرض توضيحي moves it (optimistic) and calls POST /move", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals");
  const target = column(page, "عرض توضيحي");
  await expect(card(page, "d1")).toBeVisible();

  // Each phase of the pointer drag waits for dnd-kit's own signal instead of assuming the sensor kept up: picked up
  // (past the 6 px activation distance: the handle is pressed), then over the target column (Arabic live-region
  // announcement), then released. The target is measured after the pick-up, so a late layout change cannot send the
  // drop elsewhere.
  const live = (text: string) => page.locator('[id^="DndLiveRegion"]').filter({ hasText: text });
  const handle = card(page, "d1").getByTestId("drag-handle");
  await handle.hover();
  const from = await handle.boundingBox();
  if (!from) throw new Error("no layout");
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 - 12, from.y + from.height / 2 + 4, { steps: 4 });
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  const to = await target.boundingBox();
  if (!to) throw new Error("no layout");
  await page.mouse.move(to.x + to.width / 2, to.y + 140, { steps: 20 });
  await expect(live("فوق مرحلة عرض توضيحي")).toHaveCount(1);
  await page.mouse.up();

  const call = await lastCall(api, "POST", "/api/deals/d1/move");
  expect(call?.body).toEqual({ stage_id: "s2" });
  await expect(target.locator('[data-deal-id="d1"]')).toBeVisible();
  await expect(target.getByTestId("column-count")).toHaveText("2");
  await expect(column(page, "تأهيل").getByTestId("column-count")).toHaveText("0");
  await expect(page.getByText("نُقلت الصفقة إلى «عرض توضيحي»")).toBeVisible();
});

test("keyboard drag on the handle moves a card one column; a refused move rolls back", async ({ page, api }) => {
  loggedIn(api);
  await page.route("**/api/deals/d3/move", (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "conflict", message_ar: "تعذر نقل الصفقة الآن", detail: null } }) }),
  );
  await gotoReady(page, "/deals");
  await expect(card(page, "d1")).toBeVisible();

  // RTL: the next stage is on the left.
  // Each step waits for dnd-kit's Arabic live-region announcement (the sensor measures the columns asynchronously).
  // dnd-kit's KeyboardSensor attaches its keydown listener in a setTimeout(0) after the pick-up, so an arrow pressed
  // before that timer ran was lost on a busy machine: flush the page's timer queue first (a timer scheduled now runs
  // after the sensor's), then press. Deterministic, no sleeps.
  const live = (text: string) => page.locator('[id^="DndLiveRegion"]').filter({ hasText: text });
  const flushTimers = () => page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const handle = card(page, "d1").getByTestId("drag-handle");
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  await expect(live("فوق مرحلة تأهيل")).toHaveCount(1);
  await flushTimers();
  await page.keyboard.press("ArrowLeft");
  await expect(live("فوق مرحلة عرض توضيحي")).toHaveCount(1);
  await page.keyboard.press("Space");
  await expect(live("أُفلتت الصفقة")).toHaveCount(1);
  expect((await lastCall(api, "POST", "/api/deals/d1/move"))?.body).toEqual({ stage_id: "s2" });
  await expect(column(page, "عرض توضيحي").locator('[data-deal-id="d1"]')).toBeVisible();

  // The API refuses: the card goes back to عرض سعر and the Arabic message is shown.
  await card(page, "d3").getByRole("button", { name: /إلى مرحلة أخرى/ }).click();
  await page.getByRole("menuitem", { name: "تفاوض" }).click();
  await expect(page.getByText("تعذر نقل الصفقة الآن")).toBeVisible();
  await expect(column(page, "عرض سعر").locator('[data-deal-id="d3"]')).toBeVisible();
  await expect(column(page, "تفاوض").getByTestId("column-count")).toHaveText("0");
});

test("«نقل إلى…» into the lost stage requires a reason; won asks for a confirmation", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals");
  await card(page, "d2").getByRole("button", { name: /إلى مرحلة أخرى/ }).click();
  await page.getByRole("menuitem", { name: "مفقودة" }).click();

  const dialog = page.getByRole("dialog", { name: "تسجيل الصفقة مفقودة" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "تأكيد الخسارة" }).click();
  await expect(dialog.getByText("سبب الخسارة مطلوب")).toBeVisible();
  expect(api.callsTo("POST", "/api/deals/d2/move")).toHaveLength(0);

  await dialog.getByLabel("سبب الخسارة").fill("السعر أعلى من الميزانية");
  await dialog.getByRole("button", { name: "تأكيد الخسارة" }).click();
  await expect(dialog).toBeHidden();
  expect((await lastCall(api, "POST", "/api/deals/d2/move"))?.body).toEqual({ stage_id: "s6", lost_reason: "السعر أعلى من الميزانية" });
  await expect(column(page, "مفقودة").locator('[data-deal-id="d2"]')).toBeVisible();

  await card(page, "d3").getByRole("button", { name: /إلى مرحلة أخرى/ }).click();
  await page.getByRole("menuitem", { name: "مكسوبة" }).click();
  const confirm = page.getByRole("dialog", { name: "تأكيد كسب الصفقة" });
  await confirm.getByRole("button", { name: "تأكيد الكسب" }).click();
  await expect(confirm).toBeHidden();
  expect((await lastCall(api, "POST", "/api/deals/d3/move"))?.body).toEqual({ stage_id: "s5" });
  await expect(column(page, "مكسوبة").locator('[data-deal-id="d3"]')).toBeVisible();
});

test("table view: toggle in the URL, server-side sort, row opens the deal", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals");
  await page.getByRole("button", { name: "جدول" }).click();
  await expect(page).toHaveURL(/view=table/);

  const table = page.getByRole("table", { name: "جدول الصفقات" });
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("columnheader")).toHaveText(["العنوان", "الشركة", "المرحلة", "الخطة", "القيمة", "الاحتمال", "الإغلاق المتوقع", "المالك", "الحالة"]);

  await table.getByRole("button", { name: "القيمة" }).click();
  await expect(page).toHaveURL(/sort=value_sar/);
  await expect.poll(() => api.callsTo("GET", "/api/deals").some((c) => c.search.get("sort") === "value_sar")).toBe(true);
  await expect(table.getByRole("row").nth(1)).toContainText("15,000 ر.س");
  await table.getByRole("button", { name: "القيمة" }).click();
  await expect(page).toHaveURL(/sort=-value_sar/);
  await expect.poll(() => api.callsTo("GET", "/api/deals").some((c) => c.search.get("sort") === "-value_sar")).toBe(true);

  // Status filter goes to the API as `status`.
  await page.getByRole("combobox", { name: "الحالة" }).click();
  await page.getByRole("option", { name: "مفتوحة" }).click();
  await expect(page).toHaveURL(/status=open/);
  await expect.poll(() => api.callsTo("GET", "/api/deals").some((c) => c.search.get("status") === "open")).toBe(true);

  await table.getByRole("row").filter({ hasText: "شركة سنام العقارية" }).getByRole("cell").nth(2).click();
  await expect(page).toHaveURL(/\/deals\/d2$/);
  await expect(page.getByRole("heading", { level: 1, name: "اشتراك معمار — شركة سنام العقارية" })).toBeVisible();
});

test("deal page: plan change auto-fills the value and PATCH sends only the changes; inline title; «مفقودة»", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals/d2");
  await expect(page.getByRole("heading", { level: 1, name: "اشتراك معمار — شركة سنام العقارية" })).toBeVisible();
  await expect(page.getByRole("link", { name: "شركة سنام العقارية" }).first()).toHaveAttribute("href", "/companies/c4");

  const fields = page.getByTestId("deal-fields");
  const value = fields.getByLabel("القيمة (ر.س)");
  await expect(value).toHaveValue("15000");
  await fields.getByLabel("الخطة").click();
  await page.getByRole("option", { name: "الاحترافية" }).click();
  await expect(value).toHaveValue("30000");
  await fields.getByRole("button", { name: "حفظ", exact: true }).click();
  expect((await lastCall(api, "PATCH", "/api/deals/d2"))?.body).toEqual({ plan: "professional", value_sar: 30000 });

  // The form starts again from the saved deal; a typed value is kept on a plan change, a catalogue price is
  // replaced (trial = 3 × basic monthly), and enterprise has no price.
  await expect(page.getByTestId("deal-summary")).toContainText("30,000 ر.س");
  await expect(fields.getByRole("button", { name: "حفظ", exact: true })).toBeDisabled();
  await value.fill("27000");
  await fields.getByLabel("الخطة").click();
  await page.getByRole("option", { name: "الأساسية" }).click();
  await expect(value).toHaveValue("27000");
  await value.fill("15000");
  await fields.getByLabel("الخطة").click();
  await page.getByRole("option", { name: "تجربة" }).click();
  await expect(value).toHaveValue("3750");
  await fields.getByLabel("الخطة").click();
  await page.getByRole("option", { name: "المؤسسات" }).click();
  await expect(value).toHaveValue("");

  // Inline title.
  await page.getByRole("button", { name: "تعديل العنوان" }).click();
  await page.getByLabel("عنوان الصفقة").fill("اشتراك سنام — الفروع");
  await page.getByRole("button", { name: "حفظ العنوان" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "اشتراك سنام — الفروع" })).toBeVisible();
  await expect.poll(() => api.callsTo("PATCH", "/api/deals/d2").at(-1)?.body).toEqual({ title: "اشتراك سنام — الفروع" });

  // «مفقودة» needs a reason.
  await page.getByRole("button", { name: "مفقودة", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "تسجيل الصفقة مفقودة" });
  await dialog.getByRole("button", { name: "تأكيد الخسارة" }).click();
  await expect(dialog.getByText("سبب الخسارة مطلوب")).toBeVisible();
  await dialog.getByLabel("سبب الخسارة").fill("اختاروا منافساً");
  await dialog.getByRole("button", { name: "تأكيد الخسارة" }).click();
  expect((await lastCall(api, "POST", "/api/deals/d2/lost"))?.body).toEqual({ lost_reason: "اختاروا منافساً" });
  await expect(page.getByTestId("deal-summary")).toContainText("اختاروا منافساً");
});

test("quote: editor posts items and VAT, totals live, preview iframe shows the HTML", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals/d1");
  await page.getByRole("button", { name: "عرض سعر جديد" }).click();
  const dialog = page.getByRole("dialog", { name: "عرض سعر جديد" });
  await expect(dialog.getByLabel("وصف البند 1")).toHaveValue("اشتراك معمار — الباقة الاحترافية (سنوي)");
  await expect(dialog.getByLabel("سعر وحدة البند 1")).toHaveValue("30000");

  await dialog.getByRole("button", { name: "إضافة بند" }).click();
  await dialog.getByLabel("وصف البند 2").fill("تدريب فريق الموقع");
  await dialog.getByLabel("كمية البند 2").fill("2");
  await dialog.getByLabel("سعر وحدة البند 2").fill("1500");
  await expect(dialog.getByTestId("quote-subtotal")).toHaveText("33,000 ر.س");
  await expect(dialog.getByTestId("quote-vat")).toHaveText("4,950 ر.س");
  await expect(dialog.getByTestId("quote-total")).toHaveText("37,950 ر.س");

  await dialog.getByLabel("ضريبة القيمة المضافة 15%").click();
  await expect(dialog.getByTestId("quote-total")).toHaveText("33,000 ر.س");
  await dialog.getByLabel("ضريبة القيمة المضافة 15%").click();
  await dialog.getByLabel("مدة الصلاحية (يوم)").fill("14");
  await dialog.getByLabel("ملاحظات").fill("الأسعار بالريال السعودي");
  await dialog.getByRole("button", { name: "إنشاء العرض" }).click();

  expect((await lastCall(api, "POST", "/api/quotes"))?.body).toEqual({
    deal_id: "d1",
    items: [
      { description: "اشتراك معمار — الباقة الاحترافية (سنوي)", qty: 1, unit_price_sar: 30000 },
      { description: "تدريب فريق الموقع", qty: 2, unit_price_sar: 1500 },
    ],
    vat_rate: 0.15,
    prices_include_vat: false,
    valid_days: 14,
    notes: "الأسعار بالريال السعودي",
  });

  const preview = page.getByRole("dialog", { name: /عرض السعر Q-2026-0001/ });
  await expect(preview).toBeVisible();
  // The frame is sandboxed without scripts, so it is checked from the outside (Playwright cannot evaluate inside it).
  const frame = preview.locator('iframe[title="معاينة عرض السعر"]');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(frame).toHaveAttribute("srcdoc", /<h1>عرض سعر Q-2026-0001<\/h1>/);
  expect(await lastCall(api, "GET", "/api/quotes/q1001/html")).toBeTruthy();
  await preview.getByRole("button", { name: "إغلاق" }).last().click();

  const row = page.getByTestId("quote-row");
  await expect(row).toContainText("Q-2026-0001");
  await expect(row).toContainText("37,950 ر.س");
  await expect(row).toContainText("مسودة");

  // Status menu.
  await row.getByRole("button", { name: "تغيير حالة العرض Q-2026-0001" }).click();
  await page.getByRole("menuitemradio", { name: "مُرسل" }).click();
  expect((await lastCall(api, "POST", "/api/quotes/q1001/status"))?.body).toEqual({ status: "sent" });
  await expect(row).toContainText("مُرسل");
});

test("quote PDF: generate shows a download link; 503 pdf_unavailable shows its message", async ({ page, api, crm }) => {
  loggedIn(api);
  crm.quotes.push(quote("q7", "Q-2026-0007"), quote("q8", "Q-2026-0008", { status: "sent" }));
  await page.route("**/api/quotes/q8/pdf", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "pdf_unavailable", message_ar: "توليد PDF غير متاح: متصفح Chromium غير مثبت", detail: null } }),
    }),
  );
  await gotoReady(page, "/deals/d1");

  await page.getByRole("button", { name: "توليد ملف PDF للعرض Q-2026-0007" }).click();
  expect(await lastCall(api, "POST", "/api/quotes/q7/pdf")).toBeTruthy();
  const link = page.getByRole("link", { name: "تنزيل ملف PDF للعرض Q-2026-0007" });
  await expect(link).toHaveAttribute("href", /^\/api\/attachments\/at\d+\/download$/);

  await page.getByRole("button", { name: "توليد ملف PDF للعرض Q-2026-0008" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "توليد PDF غير متاح: متصفح Chromium غير مثبت" })).toBeVisible();
  await expect(page.getByRole("link", { name: "تنزيل ملف PDF للعرض Q-2026-0008" })).toHaveCount(0);
});

test("create a deal from the drawer (n shortcut): company required, plan fills the value", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals");
  await expect(card(page, "d1")).toBeVisible();
  await page.locator("body").press("n");
  const drawer = page.getByTestId("deal-drawer");
  await expect(drawer.getByRole("heading", { name: "صفقة جديدة" })).toBeVisible();

  await drawer.getByRole("button", { name: "إضافة الصفقة" }).click();
  await expect(drawer.getByText("اختر الشركة", { exact: true })).toBeVisible();
  expect(api.callsTo("POST", "/api/deals")).toHaveLength(0);

  await drawer.getByRole("combobox", { name: "الشركة" }).click();
  await page.getByPlaceholder("ابحث باسم الشركة…").fill("سدير");
  await page.getByRole("option", { name: /شركة سدير للتطوير/ }).click();
  await expect(drawer.getByLabel("العنوان")).toHaveAttribute("placeholder", "اشتراك معمار — شركة سدير للتطوير");
  await drawer.getByLabel("الخطة").click();
  await page.getByRole("option", { name: "الأساسية" }).click();
  await expect(drawer.getByLabel("القيمة (ر.س)")).toHaveValue("15000");
  await drawer.getByLabel("الإغلاق المتوقع").fill("2026-12-20");
  await drawer.getByRole("button", { name: "إضافة الصفقة" }).click();

  expect((await lastCall(api, "POST", "/api/deals"))?.body).toEqual({
    company_id: "c21",
    pipeline_id: "pl1",
    stage_id: "s1",
    plan: "basic",
    value_sar: 15000,
    expected_close_on: "2026-12-20",
    owner_user_id: "1",
  });
  await expect(drawer).toBeHidden();
  await expect(column(page, "تأهيل").getByTestId("column-count")).toHaveText("2");
  await expect(column(page, "تأهيل").getByRole("link", { name: "شركة سدير للتطوير" })).toBeVisible();
});

test("deal page: «مكسوبة» asks for a confirmation; delete goes back to the board", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/deals/d3");
  await page.getByRole("button", { name: "مكسوبة", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "تأكيد كسب الصفقة" });
  await confirm.getByRole("button", { name: "تأكيد الكسب" }).click();
  await expect(confirm).toBeHidden();
  expect(await lastCall(api, "POST", "/api/deals/d3/won")).toBeTruthy();
  await expect(page.getByTestId("deal-summary").getByText("مكسوبة")).toBeVisible();
  await expect(page.getByRole("button", { name: "مكسوبة", exact: true })).toHaveCount(0);

  const detailFetches = api.callsTo("GET", "/api/deals/d3").length;
  await page.getByRole("button", { name: "حذف الصفقة" }).click();
  const del = page.getByRole("dialog", { name: "حذف الصفقة؟" });
  await del.getByRole("button", { name: "حذف" }).click();
  await expect(page).toHaveURL(/\/deals$/);
  await expect.poll(() => api.callsTo("DELETE", "/api/deals/d3")).toHaveLength(1);
  await expect(page.getByText("حُذفت الصفقة")).toBeVisible();
  await expect(page.getByTestId("deal-card")).toHaveCount(2);
  // The detail query was stopped before the delete, so nothing refetched the deleted deal (no 404 toast).
  expect(api.callsTo("GET", "/api/deals/d3")).toHaveLength(detailFetches);
});
