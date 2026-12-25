// Campaigns: list with live counters, monitor (live progress, pause/resume/abort, send next now), results and re-run.

import { campaignRecord, seedCompletedRecipients, seedRunningRecipients } from "./wa-mock/campaigns";
import { nowIso } from "./wa-mock/core";
import { expect, gotoReady, lastCall, loggedIn, test } from "./wa-fixtures";

test("list: server paging, live counters from campaign.progress without a refetch, status filter, row click", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/campaigns");
  await expect(page.getByRole("heading", { level: 1, name: "الحملات" })).toBeVisible();
  const table = page.getByRole("table", { name: "الحملات" });
  const riyadh = table.getByRole("row").filter({ hasText: "حملة الرياض A1 — أكتوبر" });
  await expect(riyadh).toContainText("قيد الإرسال");
  await expect(riyadh).toContainText("افتتاحية ريحان");
  await expect(riyadh.getByTestId("count-scheduled")).toHaveText("5");
  await expect(riyadh.getByTestId("count-sent")).toHaveText("7"); // sent 4 + delivered 1 + replied 2
  await expect(riyadh.getByTestId("count-replied")).toHaveText("2");
  await expect.poll(() => lastCall(api, "GET", "/api/campaigns")?.search.get("page_size")).toBe("25");

  const listCalls = api.callsTo("GET", "/api/campaigns").length;
  await api.sendLive("campaign.progress", {
    campaign_id: "c1",
    status: "paused",
    counts: { total: 12, scheduled: 2, sent: 7, delivered: 1, replied: 2 },
  });
  await expect(riyadh.getByTestId("count-scheduled")).toHaveText("2");
  await expect(riyadh.getByTestId("count-sent")).toHaveText("10");
  await expect(riyadh).toContainText("متوقفة مؤقتاً");
  expect(api.callsTo("GET", "/api/campaigns").length).toBe(listCalls); // patched in the cache, no refetch

  await page.getByTestId("campaign-status-filter").getByRole("button", { name: "مكتملة" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/campaigns")?.search.getAll("status")).toEqual(["completed"]);
  await expect(page).toHaveURL(/status=completed/);
  await expect(table.getByRole("row")).toHaveCount(2);
  await table.getByRole("row").filter({ hasText: "حملة جدة التجريبية" }).click();
  await expect(page).toHaveURL(/\/campaigns\/c2$/);
  await expect(page.getByRole("heading", { level: 1, name: "حملة جدة التجريبية" })).toBeVisible();
});

test("list: drafts open the wizard, can be deleted after confirmation, and n starts a new campaign", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.campaignsArea.campaigns.unshift(
    campaignRecord("c9", "مسودة تجريبية", "draft", { created_at: nowIso(), template_id: null, template_name: null, launched_at: null }),
    campaignRecord("c8", "حملة قيد المراجعة", "review", { created_at: nowIso() }),
  );
  await gotoReady(page, "/campaigns");
  const table = page.getByRole("table", { name: "الحملات" });
  // A campaign in review opens the wizard. It can also be deleted (CampaignsPage DELETABLE, API
  // campaigns/service.py DELETABLE; campaigns-extras.spec.ts covers the rule). The old «no delete» check only passed
  // while the list had not loaded yet.
  await expect(table.getByRole("link", { name: "حملة قيد المراجعة" })).toHaveAttribute("href", "/campaigns/c8/wizard");
  await expect(table.getByRole("row").filter({ hasText: "حملة قيد المراجعة" }).getByRole("button", { name: "حذف" })).toBeVisible();

  const draft = table.getByRole("row").filter({ hasText: "مسودة تجريبية" });
  await draft.getByRole("button", { name: "حذف" }).click();
  const dialog = page.getByRole("dialog", { name: "حذف المسودة؟" });
  await expect(dialog).toContainText("مسودة تجريبية");
  await dialog.getByRole("button", { name: "حذف" }).click();
  await expect.poll(() => api.callsTo("DELETE", "/api/campaigns/c9").length).toBe(1);
  await expect(table.getByRole("row").filter({ hasText: "مسودة تجريبية" })).toHaveCount(0);
  await expect.poll(() => wa.campaignsArea.campaigns.some((c) => c.id === "c9")).toBe(false);

  await page.getByRole("heading", { level: 1, name: "الحملات" }).click();
  await page.keyboard.press("KeyN");
  await expect(page).toHaveURL(/\/campaigns\/new$/);
  await expect(page.getByRole("heading", { level: 1, name: "حملة جديدة" })).toBeVisible();
});

test("monitor: progress, timeline with table view, live campaign.progress, send next now, pause/resume/abort", async ({ page, api, wa }) => {
  loggedIn(api);
  seedRunningRecipients(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c1");
  await expect(page.getByRole("heading", { level: 1, name: "حملة الرياض A1 — أكتوبر" })).toBeVisible();
  await expect(page.getByTestId("campaign-status")).toContainText("قيد الإرسال");
  await expect(page.getByTestId("progress-scheduled")).toHaveText("5");
  await expect(page.getByTestId("progress-sent")).toHaveText("4");
  await expect(page.getByTestId("progress-replied")).toHaveText("2");
  await expect(page.getByTestId("remaining")).toContainText("متبقٍ 5");

  // planned-vs-sent chart: legend for two series and the table view
  const chart = page.getByTestId("timeline-chart");
  await expect(chart).toContainText("مخطط");
  await expect(chart).toContainText("مرسل");
  await expect(chart.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await chart.getByTestId("chart-table-toggle").click();
  const tl = chart.getByRole("table", { name: "المخطط مقابل المرسل" });
  await expect(tl.getByRole("columnheader")).toHaveText(["الساعة", "مخطط", "مرسل"]);
  await expect.poll(() => tl.getByRole("row").count()).toBeGreaterThan(3);

  // next sends, accounts, recipients (ticks + inbox link), log
  await expect(page.getByTestId("next-sends").getByRole("listitem")).toHaveCount(5);
  await expect(page.getByTestId("monitor-accounts")).toContainText("WA-1");
  const recipients = page.getByRole("table", { name: "المستلمون" });
  const first = recipients.getByRole("row").filter({ hasText: "شركة ريحان العقارية" });
  await expect(first.locator('[data-message-status="read"] [data-tick="read"]')).toBeVisible();
  await expect(first.getByRole("link", { name: "فتح المحادثات" })).toHaveAttribute("href", "/inbox?company_id=42");
  await expect(page.getByTestId("monitor-log").getByRole("link", { name: "فتح المحادثة" }).last()).toHaveAttribute("href", "/inbox/77");

  // live: the dispatcher sends one (mock state changes) and the server pushes campaign.progress
  const r8 = wa.campaignsArea.recipients.find((r) => r.id === "c1-r8");
  if (!r8) throw new Error("seed missing");
  Object.assign(r8, { status: "sent", message_id: "cm8", message_status: "sent", sent_at: nowIso() });
  const monitorCalls = api.callsTo("GET", "/api/campaigns/c1/monitor").length;
  await api.sendLive("campaign.progress", { campaign_id: "c1", status: "running", counts: { total: 12, scheduled: 4, sent: 5, delivered: 1, replied: 2 } });
  await expect(page.getByTestId("progress-scheduled")).toHaveText("4");
  await expect(page.getByTestId("progress-sent")).toHaveText("5");
  await expect.poll(() => api.callsTo("GET", "/api/campaigns/c1/monitor").length).toBeGreaterThan(monitorCalls);

  // send next now → result card
  await page.getByTestId("send-next").click();
  await expect(page.getByTestId("send-result")).toContainText("أُرسلت الرسالة التالية الآن");
  await expect(page.getByTestId("send-result")).toContainText("WA-m");
  await expect.poll(() => api.callsTo("POST", "/api/campaigns/c1/send-next-now")).toHaveLength(1);
  await expect(page.getByTestId("progress-scheduled")).toHaveText("3");

  // pause → banner with the reason; resume; abort with confirmation
  await page.getByRole("button", { name: "إيقاف مؤقت" }).click();
  await expect(page.getByTestId("pause-banner")).toContainText("السبب: إيقاف يدوي");
  await expect(page.getByTestId("campaign-status")).toContainText("متوقفة مؤقتاً");
  await expect(page.getByTestId("send-next")).toHaveCount(0);
  await page.getByRole("button", { name: "استئناف" }).click();
  await expect(page.getByText(/استُؤنفت الحملة/)).toBeVisible();
  await expect(page.getByTestId("campaign-status")).toContainText("قيد الإرسال");
  await expect.poll(() => api.callsTo("POST", "/api/campaigns/c1/resume")).toHaveLength(1);

  await page.getByRole("button", { name: "إلغاء الحملة" }).click();
  const dialog = page.getByRole("dialog", { name: "إلغاء الحملة؟" });
  await dialog.getByRole("button", { name: "إلغاء الحملة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/campaigns/c1/abort").length).toBe(1);
  await expect(page.getByTestId("campaign-status")).toContainText("ملغاة");
  await expect(page.getByTestId("progress-skipped")).toHaveText("3");
  await expect(page.getByRole("button", { name: "إيقاف مؤقت" })).toHaveCount(0);
});

test("monitor: send-next-now errors and unknown delivery are shown inline; kill switch banner", async ({ page, api, wa }) => {
  loggedIn(api);
  seedRunningRecipients(wa.campaignsArea);
  wa.campaignsArea.sendNextMode = "unknown";
  await gotoReady(page, "/campaigns/c1");
  await page.getByTestId("send-next").click();
  await expect(page.getByTestId("send-result")).toContainText("لم يتأكد الإرسال");
  wa.campaignsArea.killSwitch = true;
  await page.getByTestId("send-next").click();
  await expect(page.getByTestId("send-next-error")).toHaveText("مفتاح الإيقاف الطارئ مفعّل");
  await expect(page.getByText("مفتاح الإيقاف الطارئ مفعّل؛ لن تُرسل أي رسالة")).toBeVisible();
});

test("results: funnel with rates and table, per-variant comparison, exclusion reasons, re-run for the excluded", async ({ page, api, wa }) => {
  loggedIn(api);
  seedCompletedRecipients(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c2");
  await page.getByRole("tab", { name: "النتائج" }).click();
  await expect(page).toHaveURL(/tab=results/);

  const funnel = page.getByTestId("funnel-chart");
  await expect(funnel.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await funnel.getByTestId("chart-table-toggle").click();
  const ft = funnel.getByRole("table", { name: "قمع النتائج" });
  await expect(ft.getByRole("row").nth(1)).toHaveText(/أُرسلت\s*7\s*100٪/);
  await expect(ft.getByRole("row").filter({ hasText: "ردّ" })).toContainText("28.6٪");
  await expect(ft.getByRole("row").filter({ hasText: "فشلت" })).toContainText("1");

  const variants = page.getByRole("table", { name: "نتائج النسخ" });
  const a = variants.getByRole("row").filter({ hasText: /^A/ });
  await expect(a).toContainText("25٪");
  await expect(variants.getByRole("row").filter({ hasText: /^B/ })).toContainText("33.3٪");

  const excluded = page.getByTestId("excluded-reasons");
  await expect(excluded.locator('[data-reason="opted_out"]')).toContainText("1");
  await expect(excluded.locator('[data-reason="no_mobile"]')).toContainText("لا يوجد رقم صالح لواتساب");

  await page.getByTestId("rerun-excluded").click();
  await page.getByRole("dialog", { name: "إنشاء مسودة للمستبعدين؟" }).getByRole("button", { name: "إنشاء المسودة" }).click();
  await expect(page).toHaveURL(/\/campaigns\/c\d+\/wizard\?step=1$/);
  await expect(page.getByRole("heading", { level: 1, name: "إعداد الحملة: حملة جدة التجريبية — إعادة" })).toBeVisible();
  // the draft's saved company_ids come back ticked in the audience picker
  await expect(page.getByTestId("selected-count")).toHaveText("الشركات المحددة: 3");
  await expect(page.getByTestId("audience-total")).toContainText("3");
  await expect(page.getByTestId("audience-included")).toContainText("1");
  await expect.poll(() => api.callsTo("POST", "/api/campaigns/c2/rerun-excluded")).toHaveLength(1);
});
