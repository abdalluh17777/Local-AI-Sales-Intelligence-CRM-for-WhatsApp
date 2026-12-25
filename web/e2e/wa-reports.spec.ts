// التقارير — KPI landing with the range selector, funnel (group by, table toggle), reply heatmap (7 × 24, best
// hours), campaigns, templates, activity, pipeline, response times, CSV links and unavailable reports.

import { REACT_DEV } from "./fixtures";
import { expect, gotoReady, lastCall, loggedIn, reloadReady, test } from "./wa-fixtures";

const ymd = (offsetDays: number) => new Date(Date.now() - offsetDays * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Riyadh" });

test("landing: KPI tiles, top intents and AI decisions; the range selector refetches with range=7d", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/reports");
  await expect(page.getByRole("heading", { level: 1, name: "التقارير" })).toBeVisible();
  const tiles = page.getByTestId("kpi-tiles");
  await expect(tiles.getByRole("group", { name: "معدل الرد" })).toContainText("24٪");
  await expect(tiles.getByRole("group", { name: "معدل الرد" })).toContainText("36 من 150 شركة");
  await expect(tiles.getByRole("group", { name: "رسائل مرسلة" })).toContainText("612");
  await expect(tiles.getByRole("group", { name: "رسائل مرسلة" })).toContainText("مستلمة: 188");
  await expect(tiles.getByRole("group", { name: "صفقات مكسوبة" })).toContainText("135,000 ر.س");
  await expect(tiles.getByRole("group", { name: "متوسط أول رد" })).toContainText("143");
  await expect(tiles.getByRole("group", { name: "قبول اقتراحات الذكاء" })).toContainText("86.7٪");
  await expect(page.getByTestId("top-intents")).toContainText("مهتم");
  await expect(page.getByTestId("top-intents")).toContainText("14");
  await expect(page.getByTestId("ai-suggestions")).toContainText("40");
  await expect.poll(() => lastCall(api, "GET", "/api/reports/overview")?.search.get("range")).toBe("30d");
  // Other reports take from/to (the last 30 Riyadh days).
  await expect.poll(() => lastCall(api, "GET", "/api/reports/funnel")?.search.get("from")).toBe(ymd(29));
  await expect.poll(() => lastCall(api, "GET", "/api/reports/funnel")?.search.get("to")).toBe(ymd(0));

  const range = page.getByTestId("range-select");
  await range.getByRole("button", { name: "7 أيام" }).click();
  await expect(range.getByRole("button", { name: "7 أيام" })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/range=7d/);
  await expect.poll(() => lastCall(api, "GET", "/api/reports/overview")?.search.get("range")).toBe("7d");
  await expect(tiles.getByRole("group", { name: "رسائل مرسلة" })).toContainText("143");
  await expect.poll(() => lastCall(api, "GET", "/api/reports/funnel")?.search.get("from")).toBe(ymd(6));
  await expect(page.getByTestId("reports-overview").getByTestId("csv-link")).toHaveAttribute("href", "/api/reports/overview?range=7d&format=csv");

  await reloadReady(page);
  await expect(range.getByRole("button", { name: "7 أيام" })).toHaveAttribute("aria-pressed", "true");
});

test("funnel: chart with a table toggle, group by city, rows per group and a CSV link with format=csv", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/reports");
  const card = page.getByTestId("funnel-card");
  await expect(card.getByRole("heading", { name: "قمع التحويل" })).toBeVisible();
  await expect(card.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await expect.poll(() => lastCall(api, "GET", "/api/reports/funnel")?.search.get("group_by")).toBe("audit_class");
  await expect(page.getByTestId("funnel-groups")).toContainText("A1");

  await card.getByTestId("funnel-group-by").click();
  await page.getByRole("option", { name: "المدينة" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/reports/funnel")?.search.get("group_by")).toBe("city");
  const groups = page.getByTestId("funnel-groups");
  await expect(groups.getByRole("heading")).toHaveText("حسب المدينة");
  await expect(groups).toContainText("الرياض");
  await expect(groups).toContainText("الإجمالي");
  await expect(groups.getByRole("columnheader", { name: "التحويل الكلي" })).toBeVisible();

  const csv = card.getByTestId("csv-link");
  await expect(csv).toHaveAttribute("href", /^\/api\/reports\/funnel\?.*group_by=city.*&format=csv$/);
  await expect(csv).toHaveAttribute("href", /from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);

  await card.getByTestId("chart-table-toggle").click();
  const table = card.getByRole("table", { name: "قمع التحويل" });
  await expect(table).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(10);
  await expect(table.getByRole("row").nth(1)).toContainText("مستهدف");
  await expect(table.getByRole("row").nth(2)).toContainText("90.2٪");
  await card.getByTestId("chart-table-toggle").click();
  await expect(table).toBeHidden();
});

test("heatmap: 7 × 24 cells on the ramp (Sunday first), a hover tooltip, best hours and a table view", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/reports");
  await page.getByTestId("reports-tab-heatmap").click();
  await expect(page).toHaveURL(/tab=heatmap/);
  await expect.poll(() => api.callsTo("GET", "/api/reports/reply-heatmap").length).toBeGreaterThan(0);
  const card = page.getByTestId("heatmap-card");
  await expect(card.getByTestId("heat-cell")).toHaveCount(7 * 24);
  await expect(card.getByTestId("heat-row")).toHaveCount(7);
  await expect(card.getByTestId("heat-row").first()).toContainText("الأحد");
  await expect(card.getByTestId("heat-row").last()).toContainText("السبت");
  // Nothing sent on Friday morning → empty level; busy weekday mornings are on the ramp; low samples are muted.
  await expect(card.locator('[data-testid=heat-cell][data-weekday="5"][data-hour="3"]')).toHaveAttribute("data-level", "0");
  await expect(card.locator('[data-testid=heat-cell][data-weekday="0"][data-hour="10"]')).not.toHaveAttribute("data-level", "0");
  await expect(card.locator('[data-testid=heat-cell][data-weekday="0"][data-hour="20"]')).toHaveAttribute("data-muted", "true");
  await expect(card.getByTestId("heat-legend")).toContainText("عينة أقل من 5");

  await card.locator('[data-testid=heat-cell][data-weekday="0"][data-hour="10"]').hover();
  const tip = card.getByTestId("heat-tooltip");
  await expect(tip).toContainText("الأحد");
  await expect(tip).toContainText("10:00");
  await expect(tip).toContainText("أُرسل 7 · ردود 3");

  const best = page.getByTestId("best-hours").getByTestId("best-hour");
  await expect(best).toHaveCount(5);
  await expect(best.first()).toContainText("٪");

  await card.getByTestId("chart-table-toggle").click();
  const table = card.getByRole("table", { name: "خريطة الردود" });
  await expect(table.getByRole("row")).toHaveCount(8);
  await expect(table.getByRole("columnheader", { name: "23:00" })).toBeVisible();
  await expect(card.getByTestId("csv-link")).toHaveAttribute("href", /^\/api\/reports\/reply-heatmap\?from=.*&format=csv$/);
});

test("campaigns, templates, activity, pipeline and response times render; every CSV link carries format=csv", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/reports?tab=campaigns");
  const campaigns = page.getByTestId("campaigns-table");
  await expect(campaigns).toContainText("حملة المطورين – سبتمبر");
  await expect(campaigns).toContainText("25٪");
  await expect(campaigns).toContainText("مكتملة");
  await expect(campaigns.getByRole("columnheader", { name: "أفضل نسخة" })).toBeVisible();
  await expect(page.getByTestId("campaigns-card").locator(".recharts-bar-rectangle")).toHaveCount(3);
  await expect(page.getByTestId("campaigns-card").getByTestId("csv-link")).toHaveAttribute("href", /^\/api\/reports\/campaigns\?.*format=csv$/);

  await page.getByTestId("reports-tab-templates").click();
  const templates = page.getByTestId("templates-card");
  await expect(templates.getByTestId("template-row")).toHaveCount(2);
  await expect(templates.getByTestId("variant-row")).toHaveCount(0);
  await templates.getByRole("button", { name: "عرض نسخ افتتاحية المطورين" }).click();
  await expect(templates.getByTestId("variant-row")).toHaveCount(2);
  await expect(templates.getByRole("button", { name: "إخفاء نسخ افتتاحية المطورين" })).toHaveAttribute("aria-expanded", "true");
  await expect(templates.getByTestId("csv-link")).toHaveAttribute("href", /^\/api\/reports\/templates\?.*format=csv$/);

  await page.getByTestId("reports-tab-activity").click();
  const activity = page.getByTestId("activity-card");
  await expect(activity).toContainText("رسائل مرسلة");
  await expect(activity).toContainText("ردود معالجة");
  await activity.getByTestId("activity-group-by").click();
  await page.getByRole("option", { name: "اليوم" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/reports/activity")?.search.get("group_by")).toBe("day");
  await activity.getByTestId("chart-table-toggle").click();
  await expect(activity.getByRole("table")).toContainText("الإجمالي");
  await expect(activity.getByTestId("csv-link")).toHaveAttribute("href", /^\/api\/reports\/activity\?.*group_by=day&format=csv$/);

  await page.getByTestId("reports-tab-pipeline").click();
  const pipeline = page.getByTestId("pipeline-tab");
  await expect(pipeline.getByTestId("pipeline-stages")).toContainText("عرض توضيحي");
  await expect(pipeline.getByTestId("pipeline-stages")).toContainText("180,000 ر.س");
  await expect(pipeline.getByRole("group", { name: "نسبة الفوز" })).toContainText("66.7٪");
  await expect(pipeline.getByTestId("pipeline-lost-reasons")).toContainText("السعر مرتفع");
  await expect(pipeline.getByTestId("pipeline-months").locator(".recharts-bar-rectangle path").first()).toBeVisible();
  for (const link of await pipeline.getByTestId("csv-link").all()) await expect(link).toHaveAttribute("href", /^\/api\/reports\/pipeline\?.*format=csv$/);

  await page.getByTestId("reports-tab-responses").click();
  const first = page.getByTestId("first-reply-card");
  await expect(first.getByTestId("dist-stats")).toContainText("المتوسط 6.2 ساعة");
  await expect(first.getByTestId("dist-stats")).toContainText("بلا رد 8");
  await expect(page.getByTestId("operator-reply-card").getByTestId("dist-stats")).toContainText("الوسيط 1.3 ساعة");
  await first.getByTestId("chart-table-toggle").click();
  await expect(first.getByRole("table")).toContainText("أقل من ساعة");
  await expect(first.getByTestId("csv-link")).toHaveAttribute("href", /^\/api\/reports\/response-times\?.*format=csv$/);
});

test("a report answering 404 (or 500) shows «التقرير غير متاح بعد» while the other tabs keep working", async ({ page, api, wa }) => {
  wa.reportsArea.data.campaigns = null;
  wa.reportsArea.status["reply-heatmap"] = 500;
  loggedIn(api);
  await gotoReady(page, "/reports?tab=campaigns");
  const campaignsCard = page.getByTestId("campaigns-card");
  await expect(campaignsCard.getByTestId("unavailable-card")).toContainText("التقرير غير متاح بعد");
  await expect(page.getByTestId("campaigns-table")).toHaveCount(0);
  await expect(page.getByTestId("kpi-tiles").getByRole("group", { name: "معدل الرد" })).toContainText("24٪");

  await page.getByTestId("reports-tab-templates").click();
  await expect(page.getByTestId("templates-card").getByTestId("template-row")).toHaveCount(2);

  await page.getByTestId("reports-tab-heatmap").click();
  await expect(page.getByTestId("heatmap-card").getByTestId("unavailable-card")).toBeVisible();
  // No retries on a server error: the card shows at once (one request per mount; StrictMode mounts twice).
  const heatmapCalls = api.callsTo("GET", "/api/reports/reply-heatmap").length;
  expect(heatmapCalls).toBeGreaterThanOrEqual(1);
  expect(heatmapCalls).toBeLessThanOrEqual(REACT_DEV ? 2 : 1);

  await page.getByTestId("reports-tab-funnel").click();
  await expect(page.getByTestId("funnel-groups")).toContainText("A1");
});

test("every report unavailable: the landing still renders its title and unavailable cards", async ({ page, api, wa }) => {
  for (const k of Object.keys(wa.reportsArea.data)) wa.reportsArea.data[k] = null;
  loggedIn(api);
  await gotoReady(page, "/reports");
  await expect(page.getByRole("heading", { level: 1, name: "التقارير" })).toBeVisible();
  await expect(page.getByTestId("unavailable-card")).toHaveCount(2);
  await page.getByTestId("reports-tab-pipeline").click();
  await expect(page.getByTestId("unavailable-card")).toHaveCount(2);
  await page.getByTestId("reports-tab-responses").click();
  await expect(page.getByTestId("unavailable-card")).toHaveCount(3);
});
