// Campaign wizard: the six steps from the companies screen, the planner's window_too_small suggestion, the review
// grid (colour filter, inline edit, exclude, approve-all-green, red not approvable) and launch errors.

import type { Page } from "@playwright/test";

import { reason, seedReviewCampaign, seedRunningRecipients } from "./wa-mock/campaigns";
import { gate } from "./wa-mock/core";
import { expect, gotoReady, lastCall, loggedIn, reloadReady, test } from "./wa-fixtures";

const rail = (page: Page) => page.getByRole("navigation", { name: "خطوات الحملة" });

test("wizard: six steps from /campaigns/new?company_ids=42,43,44 with the request payloads, then the monitor", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/campaigns/new?company_ids=42,43,44");
  await expect(page.getByRole("heading", { level: 1, name: "حملة جديدة" })).toBeVisible();
  await expect(rail(page).getByRole("button", { name: /الجمهور/ })).toHaveAttribute("aria-current", "step");
  await expect(rail(page).getByRole("button", { name: /القالب/ })).toBeDisabled();
  // the passed companies arrive ticked in the picker (one brief lookup by id, archived ones included)
  const picker = page.getByTestId("audience-picker");
  await expect(picker.getByTestId("selected-count")).toHaveText("الشركات المحددة: 3");
  await expect.poll(() => lastCall(api, "POST", "/api/companies/brief")?.body).toEqual({ ids: ["42", "43", "44"], is_archived: null });
  await picker.getByRole("button", { name: /^المحددة/ }).click();
  const chosen = picker.getByRole("table", { name: "شركات الحملة" });
  await expect(chosen.getByRole("row")).toHaveCount(4);
  await expect(chosen).toContainText("شركة ريحان العقارية");
  await expect(chosen).toContainText("شركة باحة المشاريع");
  await expect(chosen).toContainText("شركة اختبار");

  // step 1 — name is required; "not contacted in N days" becomes the campaign's dedupe_days
  await page.getByTestId("resolve-audience").click();
  await expect(page.getByText("اكتب اسماً للحملة")).toBeVisible();
  await page.getByLabel("اسم الحملة").fill("حملة اختبار المعالج");
  await page.getByLabel("لم نتواصل معها خلال (يوم)").fill("30");
  await page.getByTestId("resolve-audience").click();
  await expect(page).toHaveURL(/\/campaigns\/c\d+\/wizard\?step=1$/);
  const id = /\/campaigns\/(c\d+)\//.exec(page.url())?.[1] ?? "";
  await expect.poll(() => lastCall(api, "POST", "/api/campaigns")?.body).toEqual({ name: "حملة اختبار المعالج", dedupe_days: 30 });
  await expect.poll(() => lastCall(api, "POST", `/api/campaigns/${id}/audience`)?.body).toEqual({ filter: { company_ids: ["42", "43", "44"] } });
  await expect(page.getByTestId("audience-total")).toContainText("3");
  await expect(page.getByTestId("audience-included")).toContainText("1");
  await expect(page.getByTestId("audience-excluded")).toContainText("2");
  await expect(page.getByTestId("audience-summary").locator('[data-reason="recent_contact"]')).toContainText("تم التواصل خلال فترة منع التكرار");
  const recipients = page.getByRole("table", { name: "المستلمون" });
  await expect(recipients.getByRole("row").filter({ hasText: "شركة اختبار" })).toContainText("+966500000001");
  await expect(recipients.getByRole("row").filter({ hasText: "شركة اختبار" }).getByRole("img", { name: "مسجل في واتساب" })).toBeVisible();
  await recipients.page().getByRole("button", { name: "المستبعدون" }).click();
  await expect.poll(() => lastCall(api, "GET", `/api/campaigns/${id}/recipients`)?.search.getAll("status")).toEqual(["excluded"]);
  await expect(recipients.getByRole("row")).toHaveCount(3);
  await page.getByTestId("wizard-next").click();

  // step 2 — template, variant weight, save
  await expect(page).toHaveURL(new RegExp(`/campaigns/${id}/wizard\\?step=2$`));
  await expect(rail(page).getByRole("button", { name: /الجمهور/ })).toHaveAttribute("data-state", "complete");
  await page.getByRole("radio", { name: /افتتاحية ريحان/ }).click();
  await expect(page.getByTestId("template-body")).toContainText("هل يناسبكم أن أرسل نبذة قصيرة؟");
  await page.getByLabel("وزن النسخة B").fill("3");
  await page.getByRole("button", { name: "حفظ الوزن" }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/templates/t1/variants/v2")?.body).toEqual({ weight: 3 });
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/step=3$/);
  await expect.poll(() => lastCall(api, "PATCH", `/api/campaigns/${id}`)?.body).toEqual({ template_id: "t1" });

  // step 3 — personalization + preview on (up to) 5 recipients
  await page.getByRole("radio", { name: /المتغيرات \+ جملة افتتاحية/ }).click();
  await page.getByRole("button", { name: "معاينة على 5 مستلمين" }).click();
  const item = page.getByTestId("preview-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("شركة اختبار");
  await expect(item.getByTestId("missing-variables")).toContainText("ai_hook");
  await expect.poll(() => lastCall(api, "POST", "/api/templates/t1/preview")?.body).toMatchObject({ company_id: "44", contact_id: "11" });
  const preview = lastCall(api, "POST", "/api/templates/t1/preview")?.body as Record<string, unknown>;
  expect(typeof preview.seed).toBe("string");
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/step=4$/);
  await expect.poll(() => lastCall(api, "PATCH", `/api/campaigns/${id}`)?.body).toEqual({ personalization_mode: "variables+ai_hook", approval_mode: "review_all" });

  // step 4 — defaults from settings, only connected accounts, plan
  await expect(page.getByLabel("من الساعة")).toHaveValue("09:30");
  await expect(page.getByRole("checkbox", { name: /WA-1/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /WA-2/ })).toBeDisabled();
  await expect(page.getByTestId("wizard-next")).toBeDisabled();
  await page.getByTestId("run-plan").click();
  await expect(page.getByTestId("plan-planned")).toContainText("1");
  await expect.poll(() => lastCall(api, "POST", `/api/campaigns/${id}/plan`)?.body).toMatchObject({
    business_hours_json: { days: [0, 1, 2, 3, 4], start: "09:30", end: "16:30", timezone: "Asia/Riyadh" },
    wa_account_ids: ["wa1"],
    daily_cap: null,
    min_gap_seconds: 90,
    jitter_pct: 40,
    no_links_first: true,
    dedupe_days: 30,
  });
  const plan = lastCall(api, "POST", `/api/campaigns/${id}/plan`)?.body as Record<string, unknown>;
  expect(Date.parse(String(plan.window_end)) - Date.parse(String(plan.window_start))).toBe(2 * 86_400_000);
  await expect(page.getByTestId("plan-chart").locator(".recharts-bar-rectangle").first()).toBeVisible();
  await page.getByTestId("wizard-next").click();

  // step 5 — render, approve all green
  await expect(page).toHaveURL(/step=5$/);
  await page.getByTestId("render-button").click();
  await expect(page.getByTestId("render-summary")).toContainText("أخضر 1");
  const grid = page.getByRole("table", { name: "شبكة المراجعة" });
  await expect(grid.getByTestId("review-row")).toHaveCount(1);
  await expect(grid.getByTestId("review-row")).toHaveAttribute("data-color", "green");
  await page.getByTestId("approve-all-green").click();
  await expect(page.getByText("اعتُمد 1 مستلماً أخضر")).toBeVisible();
  await expect(grid.getByTestId("review-row")).toHaveAttribute("data-status", "approved");
  await page.getByTestId("wizard-next").click();

  // step 6 — summary, confirm, launch → monitor
  await expect(page).toHaveURL(/step=6$/);
  await expect(page.getByTestId("launch-approved")).toContainText("1");
  await expect(page.getByTestId("launch-pending")).toContainText("0");
  await expect(page.getByTestId("launch-summary")).toContainText("افتتاحية ريحان");
  await page.getByTestId("launch-button").click();
  await page.getByRole("dialog", { name: "إطلاق الحملة؟" }).getByRole("button", { name: "إطلاق" }).click();
  await expect(page).toHaveURL(new RegExp(`/campaigns/${id}$`));
  await expect(page.getByRole("heading", { level: 1, name: "حملة اختبار المعالج" })).toBeVisible();
  await expect(page.getByTestId("campaign-status")).toContainText("قيد الإرسال");
  await expect(page.getByTestId("progress-scheduled")).toHaveText("1");
  await expect.poll(() => api.callsTo("POST", `/api/campaigns/${id}/launch`)).toHaveLength(1);
});

test("schedule: window_too_small shows the suggested end, «تطبيق» re-plans; chart per hour/day with table view", async ({ page, api, wa }) => {
  loggedIn(api);
  seedReviewCampaign(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c3/wizard?step=4");
  await expect(page.getByTestId("plan-verdict")).toContainText("آخر تخطيط محفوظ");
  await page.getByLabel("بداية النافذة").fill("2027-01-10T10:00");
  await page.getByLabel("نهاية النافذة").fill("2027-01-10T10:05");
  await expect(page.getByTestId("wizard-next")).toBeDisabled();
  await page.getByTestId("run-plan").click();
  const warn = page.getByTestId("window-too-small");
  await expect(warn).toContainText("يلزم 4 رسالة والنافذة تتسع لـ 2 فقط");
  await expect(warn).toContainText("أقرب نهاية كافية");
  await expect.poll(() => lastCall(api, "POST", "/api/campaigns/c3/plan")?.body).toMatchObject({
    window_start: "2027-01-10T07:00:00.000Z",
    window_end: "2027-01-10T07:05:00.000Z",
  });

  await warn.getByRole("button", { name: "تطبيق" }).click();
  await expect(page.getByLabel("نهاية النافذة")).toHaveValue("2027-01-10T10:09");
  await expect(page.getByTestId("plan-planned")).toContainText("4");
  await expect.poll(() => api.callsTo("POST", "/api/campaigns/c3/plan")).toHaveLength(2);
  await expect.poll(() => lastCall(api, "POST", "/api/campaigns/c3/plan")?.body).toMatchObject({ window_end: "2027-01-10T07:09:00.000Z" });
  await expect(page.getByTestId("window-too-small")).toHaveCount(0);

  const chart = page.getByTestId("plan-chart");
  await expect(chart.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await chart.getByTestId("chart-table-toggle").click();
  const table = chart.getByRole("table", { name: "الرسائل المخططة" });
  await expect(table.getByRole("columnheader")).toHaveText(["الساعة", "عدد الرسائل"]);
  await expect(table.getByRole("row").nth(1)).toContainText("10:00");
  await expect(table.getByRole("row").nth(1)).toContainText("4");
  await chart.getByRole("button", { name: "لكل يوم" }).click();
  await expect(table.getByRole("columnheader")).toHaveText(["اليوم", "عدد الرسائل"]);
  await expect(table.getByRole("row")).toHaveCount(2);
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/step=5$/);
});

test("review grid: a proofreading flag names the suggested changes", async ({ page, api, wa }) => {
  loggedIn(api);
  seedReviewCampaign(wa.campaignsArea);
  const y1 = wa.campaignsArea.recipients.find((r) => r.id === "y1");
  if (!y1) throw new Error("seed missing");
  const flag = {
    ...reason("proofread_changes"),
    detail: { count: 2, changes: [{ from: "مرة", to: "جدًا", reason: "عامية → فصحى" }, { from: "", to: "،", reason: "علامة ترقيم" }] },
  };
  y1.preflight = { color: "yellow", reasons: [flag], planned_account_id: "wa1" };
  await gotoReady(page, "/campaigns/c3/wizard?step=5");
  const row = page.getByRole("table", { name: "شبكة المراجعة" }).locator('[data-recipient="y1"]');
  await expect(row.locator('td [data-color="yellow"]')).toHaveAttribute(
    "aria-label",
    "أصفر: التدقيق اقترح تعديلات: «جدًا» بدل «مرة»، إضافة «،»",
  );
});

test("review grid: colour filter with counts, red not approvable (and 409 preflight_red), inline edit re-checks, exclude, approve all green", async ({ page, api, wa }) => {
  loggedIn(api);
  seedReviewCampaign(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c3/wizard?step=5");
  const grid = page.getByRole("table", { name: "شبكة المراجعة" });
  await expect(grid.getByTestId("review-row")).toHaveCount(4);
  const colors = page.getByTestId("color-filter");
  await expect(colors.getByRole("button", { name: /أخضر/ })).toContainText("2");
  await expect(colors.getByRole("button", { name: /أصفر/ })).toContainText("1");
  await expect(colors.getByRole("button", { name: /أحمر/ })).toContainText("1");

  // the server re-checks: a row that turned red meanwhile answers 409 preflight_red
  const y1 = wa.campaignsArea.recipients.find((r) => r.id === "y1");
  if (!y1) throw new Error("seed missing");
  y1.preflight = { color: "red", reasons: [reason("blocklisted")] };
  const yRow = grid.locator('[data-recipient="y1"]');
  await yRow.getByRole("button", { name: "اعتماد" }).click();
  await expect(yRow.getByRole("alert")).toHaveText("لا يمكن اعتماد مستلم بإشارة حمراء");
  await expect.poll(() => lastCall(api, "PATCH", "/api/campaigns/c3/recipients/y1")?.body).toEqual({ status: "approved" });

  // red filter: the link row cannot be approved (disabled with a tooltip)
  await colors.getByRole("button", { name: /أحمر/ }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/campaigns/c3/recipients")?.search.getAll("color")).toEqual(["red"]);
  const red = grid.locator('[data-recipient="r1"]');
  await expect(grid.getByTestId("review-row")).toHaveCount(2); // r1 + y1 (now red on the server)
  await expect(red.getByRole("button", { name: "اعتماد" })).toBeDisabled();
  await red.getByRole("button", { name: "اعتماد" }).locator("..").hover();
  await expect(page.getByRole("tooltip")).toContainText("لا يمكن اعتماد مستلم بإشارة حمراء");
  await expect(red.locator('td [data-color="red"]')).toHaveAttribute("aria-label", "أحمر: الرسالة الأولى تحتوي رابطاً");
  await page.mouse.move(0, 0);

  // inline edit: remove the link → re-checked green, leaves the red filter
  const text = red.getByRole("textbox", { name: "نص رسالة شركة باحة المشاريع" });
  await text.fill("الأستاذة سارة، يسعدني أن أرسل لكم ملخص العرض إن ناسبكم.");
  await red.getByRole("button", { name: "حفظ النص" }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/campaigns/c3/recipients/r1")?.body).toEqual({
    rendered_text: "الأستاذة سارة، يسعدني أن أرسل لكم ملخص العرض إن ناسبكم.",
  });
  await expect(grid.locator('[data-recipient="r1"]')).toHaveCount(0);
  await expect(colors.getByRole("button", { name: /أخضر/ })).toContainText("3");

  // green filter: exclude one, then approve all green
  await colors.getByRole("button", { name: /أخضر/ }).click();
  await expect(grid.getByTestId("review-row")).toHaveCount(3);
  await expect(grid.locator('[data-recipient="r1"]')).toContainText("معدّل يدوياً");
  await grid.locator('[data-recipient="g2"]').getByRole("button", { name: "استبعاد" }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/campaigns/c3/recipients/g2")?.body).toEqual({ status: "excluded" });
  await expect(grid.getByTestId("review-row")).toHaveCount(2);
  await expect(page.getByTestId("count-excluded")).toContainText("2");

  await page.getByTestId("approve-all-green").click();
  await expect(page.getByText("اعتُمد 2 مستلماً أخضر")).toBeVisible();
  await expect(page.getByTestId("count-approved")).toContainText("2");
  await expect(grid.locator('[data-status="approved"]')).toHaveCount(2);

  // status filter: excluded rows can be restored
  await page.getByTestId("review-status-filter").getByRole("button", { name: "مستبعد" }).click();
  await colors.getByRole("button", { name: "كل الإشارات" }).click();
  await expect(grid.getByTestId("review-row")).toHaveCount(2);
  await grid.locator('[data-recipient="g2"]').getByRole("button", { name: "إرجاع للمراجعة" }).click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/campaigns/c3/recipients/g2")?.body).toEqual({ status: "pending" });
  await expect(grid.getByTestId("review-row")).toHaveCount(1);
});

test("render: progress state with live counts from campaign.progress, then the colour summary", async ({ page, api, wa }) => {
  loggedIn(api);
  seedReviewCampaign(wa.campaignsArea);
  const rendering = gate(); // POST /render answers when the test releases it
  wa.campaignsArea.renderGate = rendering;
  await gotoReady(page, "/campaigns/c3/wizard?step=5");
  await expect(page.getByTestId("render-summary")).toContainText("أخضر 2 · أصفر 1 · أحمر 1");
  await page.getByTestId("render-button").click();
  const progress = page.getByTestId("render-progress");
  await expect(progress).toContainText("جارٍ تجهيز الرسائل…");
  await expect(progress.getByRole("progressbar")).toBeVisible();
  await api.sendLive("campaign.progress", { campaign_id: "c3", status: "review", counts: { total: 5, approved: 2, pending: 2, excluded: 1 } });
  await expect(page.getByTestId("render-live-counts")).toContainText("معتمد 2");
  rendering.release();
  await expect(progress).toHaveCount(0);
  // t3 has no link: every rendered row turns green except the unverified number
  await expect(page.getByTestId("render-summary")).toContainText("أخضر 3 · أصفر 1 · أحمر 0");
  await expect(page.getByRole("table", { name: "شبكة المراجعة" }).getByTestId("review-row")).toHaveCount(4);
});

test("launch: 409 pending_recipients and no_connected_account show the API message; reload resumes the step", async ({ page, api, wa }) => {
  loggedIn(api);
  seedReviewCampaign(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c3/wizard?step=6");
  await expect(rail(page).getByRole("button", { name: /الإطلاق/ })).toHaveAttribute("aria-current", "step");
  await expect(page.getByTestId("launch-pending")).toContainText("4");
  await expect(page.getByText("4 مستلم بانتظار الاعتماد")).toBeVisible();
  const launch = async () => {
    await page.getByTestId("launch-button").click();
    const dialog = page.getByRole("dialog", { name: "إطلاق الحملة؟" });
    await dialog.getByRole("button", { name: "إطلاق" }).click();
    await expect(dialog).toBeHidden();
  };
  await launch();
  await expect(page.getByTestId("launch-error")).toHaveText("راجع كل المستلمين قبل الإطلاق");

  for (const r of wa.campaignsArea.recipients) if (r.campaign_id === "c3" && r.status === "pending") r.status = r.id === "r1" ? "excluded" : "approved";
  const wa1 = wa.accounts.find((a) => a.id === "wa1");
  if (!wa1) throw new Error("seed missing");
  wa1.status = "disconnected";
  await reloadReady(page);
  await expect(page.getByTestId("launch-pending")).toContainText("0");
  await expect(page.getByText("لا يوجد حساب واتساب متصل بين حسابات الحملة.")).toBeVisible();
  await launch();
  await expect(page.getByTestId("launch-error")).toHaveText("لا يوجد حساب واتساب متصل لهذه الحملة");

  wa1.status = "connected";
  await launch();
  await expect(page).toHaveURL(/\/campaigns\/c3$/);
  await expect(page.getByTestId("campaign-status")).toContainText("قيد الإرسال");
  await expect(page.getByTestId("progress-scheduled")).toHaveText("3");
});

const closePopover = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
};

test("audience picker: filters, row and page checkboxes, select all results, the selected view, re-resolve", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/campaigns/new");
  const picker = page.getByTestId("audience-picker");
  const grid = picker.getByRole("table", { name: "شركات الحملة" });
  const count = picker.getByTestId("selected-count");
  // the active companies, best fit first, none ticked
  await expect(grid.getByRole("row")).toHaveCount(7);
  await expect(grid.getByRole("row").nth(1)).toContainText("شركة ريحان العقارية");
  await expect(count).toHaveText("الشركات المحددة: 0");

  // a name is required, and so is at least one company
  await page.getByTestId("resolve-audience").click();
  await expect(page.getByText("اكتب اسماً للحملة")).toBeVisible();
  await expect(page.getByText("حدد شركة واحدة على الأقل")).toBeVisible();
  expect(lastCall(api, "POST", "/api/campaigns")).toBeUndefined();

  // filter by class: the grid's filters go to GET /api/companies (active companies only)
  await picker.getByTestId("filter-class").click();
  await page.getByRole("option", { name: /^A2/ }).click();
  await closePopover(page);
  await expect(grid.getByRole("row")).toHaveCount(3);
  const listCall = () => api.callsTo("GET", "/api/companies").at(-1)?.search;
  await expect.poll(() => listCall()?.getAll("audit_class")).toEqual(["A2"]);
  expect(listCall()?.get("is_archived")).toBe("false");
  expect(listCall()?.get("sort")).toBe("-fit_score");

  // «select all results» ticks every match on the server side (not only the page)
  await picker.getByTestId("select-all-results").click();
  await expect(count).toHaveText("الشركات المحددة: 2");
  await expect.poll(() => lastCall(api, "POST", "/api/companies/brief")?.body).toEqual({
    audit_class: ["A2"],
    is_archived: false,
    sort: "-fit_score",
  });
  await expect(grid.getByRole("checkbox", { name: "تحديد الكل في الصفحة" })).toBeChecked();

  // the selection survives a filter change; one more company by its row checkbox
  await picker.getByRole("button", { name: "مسح التصفية" }).click();
  await expect(grid.getByRole("row")).toHaveCount(7);
  await expect(grid.getByRole("checkbox", { name: "تحديد الكل في الصفحة" })).toHaveAttribute("data-state", "indeterminate");
  await grid.getByRole("checkbox", { name: "تحديد شركة ريحان العقارية" }).click();
  await expect(count).toHaveText("الشركات المحددة: 3");

  // the «selected» view lists the ticked companies; unticking removes one
  await picker.getByRole("button", { name: /^المحددة/ }).click();
  await expect(grid.getByRole("row")).toHaveCount(4);
  await grid.getByRole("checkbox", { name: "تحديد شركة سنام العقارية" }).click();
  await expect(count).toHaveText("الشركات المحددة: 2");
  await expect(grid.getByRole("row")).toHaveCount(3);
  await expect(grid).not.toContainText("شركة سنام العقارية");

  // the audience is built from exactly the ticked ids
  await page.getByLabel("اسم الحملة").fill("حملة الاختيار");
  await page.getByTestId("resolve-audience").click();
  await expect(page).toHaveURL(/\/campaigns\/c\d+\/wizard\?step=1$/);
  const id = /\/campaigns\/(c\d+)\//.exec(page.url())?.[1] ?? "";
  await expect
    .poll(() => [...((lastCall(api, "POST", `/api/campaigns/${id}/audience`)?.body as { filter?: { company_ids?: string[] } })?.filter?.company_ids ?? [])].sort())
    .toEqual(["42", "46"]);
  await expect(page.getByTestId("audience-total")).toContainText("2");

  // back on the saved campaign the selection is restored; changing it asks for a re-resolve before «التالي»
  await expect(count).toHaveText("الشركات المحددة: 2");
  await expect(page.getByTestId("wizard-next")).toBeEnabled();
  await picker.getByRole("button", { name: /^نتائج التصفية/ }).click();
  await grid.getByRole("checkbox", { name: "تحديد شركة باحة المشاريع" }).click();
  await expect(page.getByTestId("selection-changed")).toBeVisible();
  await expect(page.getByTestId("wizard-next")).toBeDisabled();
  await page.getByTestId("resolve-audience").click();
  await expect(page.getByTestId("selection-changed")).toHaveCount(0);
  await expect(page.getByTestId("audience-total")).toContainText("3");
  await expect(page.getByTestId("wizard-next")).toBeEnabled();

  // «clear» empties the selection
  await picker.getByTestId("clear-selection").click();
  await expect(count).toHaveText("الشركات المحددة: 0");
});

for (const [label, filter, ticked, brief] of [
  ["a class filter", { audit_class: ["A2"] }, 2, { audit_class: ["A2"], is_archived: false }],
  ["no filter (every active company)", {}, 6, { is_archived: false }],
] as const) {
  test(`audience picker: a campaign resolved before the picker with ${label} reopens with those companies ticked`, async ({ page, api, wa }) => {
    loggedIn(api);
    const saved = wa.campaignsArea.campaigns[0] as Record<string, unknown>;
    saved.status = "draft";
    saved.audience_filter_json = filter;
    saved.stats_json = { audience: { total: ticked, included: ticked, excluded: 0, by_reason: {} } };
    await gotoReady(page, `/campaigns/${String(saved.id)}/wizard?step=1`);
    const picker = page.getByTestId("audience-picker");
    await expect(picker.getByTestId("selected-count")).toHaveText(`الشركات المحددة: ${ticked}`);
    await expect.poll(() => lastCall(api, "POST", "/api/companies/brief")?.body).toEqual(brief);
    if ("audit_class" in filter) await expect(picker.getByTestId("filter-class")).toContainText("A2");
    // re-resolving keeps the same companies, now as ticked ids
    await page.getByTestId("resolve-audience").click();
    await expect
      .poll(() => ((lastCall(api, "POST", `/api/campaigns/${String(saved.id)}/audience`)?.body as { filter?: { company_ids?: string[] } })?.filter?.company_ids ?? []).length)
      .toBe(ticked);
  });
}

test("audience picker: a tick made while «select all results» is loading is kept", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/campaigns/new");
  const picker = page.getByTestId("audience-picker");
  const grid = picker.getByRole("table", { name: "شركات الحملة" });
  await picker.getByTestId("filter-class").click();
  await page.getByRole("option", { name: /^A2/ }).click();
  await closePopover(page);
  await expect(grid.getByRole("row")).toHaveCount(3);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/companies/brief", async (route) => {
    await held;
    await route.fallback();
  }, { times: 1 });
  await picker.getByTestId("select-all-results").click();
  await expect(picker.getByTestId("select-all-results")).toHaveText("جارٍ التحديد…");
  await grid.getByRole("checkbox", { name: "تحديد مجموعة الأفق للتطوير" }).click();
  await picker.getByRole("button", { name: "مسح التصفية" }).click();
  await grid.getByRole("checkbox", { name: "تحديد شركة ريحان العقارية" }).click();
  release();
  await expect(picker.getByTestId("selected-count")).toHaveText("الشركات المحددة: 3");
});

test("audience: a retry after a failed first «تحديد الجمهور» reuses the draft it created", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/campaigns/new?company_ids=42");
  await expect(page.getByTestId("selected-count")).toHaveText("الشركات المحددة: 1");
  await page.getByLabel("اسم الحملة").fill("حملة إعادة المحاولة");
  await page.route(
    "**/api/campaigns/*/audience",
    (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message_ar: "خطأ مؤقت" } }) }),
    { times: 1 },
  );
  await page.getByTestId("resolve-audience").click();
  await expect(page.getByTestId("audience-error")).toBeVisible();
  await page.getByTestId("resolve-audience").click();
  await expect(page).toHaveURL(/\/campaigns\/c\d+\/wizard\?step=1$/);
  expect(api.callsTo("POST", "/api/campaigns")).toHaveLength(1);
  const id = /\/campaigns\/(c\d+)\//.exec(page.url())?.[1] ?? "";
  await expect.poll(() => lastCall(api, "POST", `/api/campaigns/${id}/audience`)?.body).toEqual({ filter: { company_ids: ["42"] } });
});

test("390 px: wizard and monitor without horizontal page scroll; ticking a company builds the audience", async ({ page, api, wa }) => {
  loggedIn(api);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/campaigns/new");
  await page.getByLabel("اسم الحملة").fill("حملة الجوال");
  const grid = page.getByTestId("audience-picker").getByRole("table", { name: "شركات الحملة" });
  await grid.getByRole("checkbox", { name: "تحديد مجموعة الأفق للتطوير" }).click();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.getByTestId("resolve-audience").click();
  await expect(page).toHaveURL(/\/campaigns\/c\d+\/wizard\?step=1$/);
  const id = /\/campaigns\/(c\d+)\//.exec(page.url())?.[1] ?? "";
  await expect.poll(() => lastCall(api, "POST", `/api/campaigns/${id}/audience`)?.body).toEqual({ filter: { company_ids: ["46"] } });
  // company 46's only number is unverified: included (yellow at review)
  await expect(page.getByTestId("audience-total")).toContainText("1");
  expect(await overflow()).toBeLessThanOrEqual(0);

  seedRunningRecipients(wa.campaignsArea);
  await gotoReady(page, "/campaigns/c1");
  await expect(page.getByTestId("timeline-chart")).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});
