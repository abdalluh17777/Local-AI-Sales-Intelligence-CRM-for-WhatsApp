// الإعدادات › واتساب (QR / pairing flow), قائمة المنع, الذكاء الاصطناعي additions.

import { expect, gotoReady, lastCall, loggedIn, test } from "./wa-fixtures";
import { FAKE_QR } from "./wa-mock/accounts";

const OTHER_QR =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC";

test("whatsapp: add an account, link it by QR, live QR refresh and connected state", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/whatsapp");
  await expect(page.getByRole("heading", { name: "حسابات واتساب" })).toBeVisible();
  await expect(page.getByTestId("wa-account-wa1")).toContainText("متصل");
  await expect(page.getByTestId("wa-account-wa2")).toContainText("غير متصل");

  await page.getByRole("button", { name: "إضافة رقم" }).click();
  await page.getByLabel("الاسم المختصر").fill("تجريبي");
  await page.getByRole("button", { name: "إضافة", exact: true }).click();
  await expect.poll(() => (lastCall(api, "POST", "/api/wa/accounts")?.body as { label?: string } | undefined)?.label).toBe("تجريبي");
  const created = wa.accounts.find((a) => a.label === "تجريبي");
  expect(created).toBeTruthy();
  const id = String(created?.id);
  const card = page.getByTestId(`wa-account-${id}`);
  await expect(card).toContainText("غير مربوط");

  await card.getByRole("button", { name: "ربط بالمسح" }).click();
  const dialog = page.getByTestId("qr-dialog");
  await expect(dialog.getByRole("heading", { name: "ربط تجريبي بالمسح" })).toBeVisible();
  await expect(dialog.getByTestId("qr-image")).toHaveAttribute("src", FAKE_QR);
  await expect(dialog.getByTestId("qr-countdown")).toContainText("ينتهي الرمز خلال");
  await expect(dialog).toContainText("الأجهزة المرتبطة");
  await expect.poll(() => api.callsTo("POST", `/api/wa/accounts/${id}/connect`)).toHaveLength(1);

  // The gateway rotates the QR: the live event replaces the image at once.
  await api.sendLive("wa.connection", {
    account_id: id,
    status: "qr",
    qr: OTHER_QR,
    qr_expires_at: new Date(Date.now() + 55_000).toISOString(),
  });
  await expect(dialog.getByTestId("qr-image")).toHaveAttribute("src", OTHER_QR);

  // Scanned on the phone → connected.
  Object.assign(created ?? {}, { status: "connected", phone_e164: "+966500000003" });
  await api.sendLive("wa.connection", { account_id: id, status: "connected", phone: "+966500000003" });
  await expect(dialog.getByTestId("qr-success")).toContainText("تم ربط الرقم بنجاح");
  await expect(dialog.getByTestId("qr-success")).toContainText("+966500000003");
  await dialog.getByRole("button", { name: "تم" }).click();
  await expect(card).toContainText("متصل");
  await expect(card.getByRole("button", { name: "ربط بالمسح" })).toBeHidden();
});

test("whatsapp: pairing code, fake-mode banner, edit drawer and guarded delete/logout", async ({ page, api, wa }) => {
  loggedIn(api);
  const gateway = (api.state.health.components as Record<string, Record<string, unknown>>).gateway;
  if (gateway) gateway.fake = true;
  await gotoReady(page, "/settings/whatsapp");
  await expect(page.getByTestId("fake-banner")).toContainText("وضع المحاكاة");

  const card = page.getByTestId("wa-account-wa2");
  await card.getByRole("button", { name: "ربط برمز" }).click();
  const pair = page.getByTestId("pair-dialog");
  await pair.getByLabel("رقم جوال الحساب").fill("0500000002");
  await pair.getByRole("button", { name: "طلب الرمز" }).click();
  await expect(pair.getByTestId("pair-code")).toHaveText("FAKE-2026");
  await expect.poll(() => lastCall(api, "POST", "/api/wa/accounts/wa2/pair")?.body).toEqual({ phone: "0500000002" });
  await pair.getByRole("button", { name: "إغلاق", exact: true }).first().click();

  // Edit: daily cap and default flag.
  await page.getByRole("button", { name: "إجراءات WA-2" }).click();
  await page.getByRole("menuitem", { name: "تعديل" }).click();
  const drawer = page.getByTestId("account-drawer");
  await drawer.getByLabel("الحد اليومي للمحادثات الجديدة").fill("25");
  await drawer.getByRole("switch", { name: "استخدامه افتراضياً للحملات والردود" }).click();
  await drawer.getByRole("button", { name: "حفظ" }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/wa/accounts/wa2")?.body).toMatchObject({ daily_cap: 25, is_default: true, label: "WA-2" });

  // A connected account cannot be deleted; logout asks first.
  await page.getByRole("button", { name: "إجراءات WA-1" }).click();
  await expect(page.getByRole("menuitem", { name: "افصل الحساب أولاً لحذفه" })).toHaveAttribute("data-disabled", "");
  await page.getByRole("menuitem", { name: "تسجيل الخروج" }).click();
  await expect(page.getByRole("dialog", { name: "تسجيل خروج WA-1؟" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "تسجيل الخروج" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/wa/accounts/wa1/logout").length).toBe(1);
  await expect(page.getByTestId("wa-account-wa1")).toContainText("تم تسجيل الخروج");
  await expect.poll(() => wa.accounts.find((a) => a.id === "wa1")?.status).toBe("logged_out");

  // Now it can be deleted.
  await page.getByRole("button", { name: "إجراءات WA-1" }).click();
  await page.getByRole("menuitem", { name: "حذف" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "حذف" }).click();
  await expect(page.getByTestId("wa-account-wa1")).toBeHidden();
});

test("blocklist: list with sources, manual add and admin remove", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/blocklist");
  const table = page.getByRole("table", { name: "الأرقام الممنوعة" });
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table).toContainText("طلب إلغاء الاشتراك");
  await expect(table).toContainText("+966553334444");

  await page.getByRole("button", { name: "إضافة رقم" }).click();
  await page.getByLabel("الرقم").fill("0551110000");
  await page.getByLabel("السبب").fill("طلب عدم التواصل هاتفياً");
  await page.getByRole("button", { name: "إضافة", exact: true }).click();
  await expect(table).toContainText("+966551110000");
  await expect.poll(() => lastCall(api, "POST", "/api/blocklist")?.body).toEqual({ value: "0551110000", reason: "طلب عدم التواصل هاتفياً" });

  await page.getByLabel("ابحث برقم أو سبب…").fill("هاتفياً");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect.poll(() => lastCall(api, "GET", "/api/blocklist")?.search.get("q")).toBe("هاتفياً");

  await table.getByRole("button", { name: "إزالة +966551110000" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "إزالة" }).click();
  await expect.poll(() => wa.blocklist.some((b) => b.value_e164 === "+966551110000")).toBe(false);
});

test("ai settings: model status, job statistics and the quick proofread test", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/ai");
  const status = page.getByTestId("ai-status");
  await expect(status).toContainText("النموذج جاهز على المعالج الرسومي");
  await expect(status).toContainText("100٪");
  await expect(status).toContainText("9.4");
  const jobs = page.getByRole("table", { name: "إحصاءات مهام الذكاء الاصطناعي" });
  await expect(jobs).toContainText("تصنيف الردود");
  await expect(jobs).toContainText("9.8 ث");
  await expect(jobs).toContainText("14.2 ث");

  const test = page.getByTestId("ai-quick-test");
  await test.getByRole("button", { name: "تشغيل الاختبار" }).click();
  await expect(test).toContainText("استجاب النموذج خلال 2.1 ث");
  await expect(test.getByTestId("proofread-diff").locator("ins")).toContainText(["إذا"]);
  await expect.poll(() => lastCall(api, "POST", "/api/ai/proofread")?.body).toMatchObject({ purpose: "reply" });
});
