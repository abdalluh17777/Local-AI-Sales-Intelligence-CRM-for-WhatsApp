// المهام والتقويم: list / board / week views, filters in the URL, row menu (snooze, delete), complete,
// task drawer (create, edit, validation), ICS link, and the page with every CRM endpoint missing (404).

import { expect as baseExpect, test as baseTest } from "./fixtures";
import { closePopover, expect, gotoReady, loggedIn, test, type MockApi } from "./crm-fixtures";

const lastCall = (api: MockApi, method: string, path: string) => api.callsTo(method, path).at(-1);

/** Riyadh calendar day (UTC+3) of `now`, and the Sunday that starts its week. */
function thisWeekStart(now = Date.now()): string {
  const day = new Date(now + 3 * 3600_000).toISOString().slice(0, 10);
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

test("list shows open tasks, ICS link follows the assignee filter, n opens a new task", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks");
  await expect(page.getByRole("heading", { level: 1, name: "المهام والتقويم" })).toBeVisible();
  const table = page.getByRole("table", { name: "قائمة المهام" });
  await expect(table.getByRole("button", { name: "متابعة عرض باحة", exact: true })).toBeVisible();
  await expect(table.getByRole("button", { name: "إرسال ملف التعريف لروافد", exact: true })).toBeVisible();
  await expect(table.getByRole("button", { name: "مكالمة سابقة", exact: true })).toHaveCount(0); // done: hidden by default
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.getAll("status")).toEqual(["open"]);
  // Overdue task: red due cell with the screen-reader label.
  await expect(table.getByRole("row").filter({ hasText: "إرسال ملف التعريف لروافد" }).getByText("متأخرة")).toBeAttached();

  const ics = page.getByRole("link", { name: "تصدير التقويم (ICS)" });
  await expect(ics).toHaveAttribute("href", "/api/tasks/calendar.ics");
  await page.getByRole("button", { name: "مهامي" }).click();
  await expect(page.getByRole("button", { name: "مهامي" })).toHaveAttribute("aria-pressed", "true");
  await expect(ics).toHaveAttribute("href", "/api/tasks/calendar.ics?assignee_user_id=1");
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.get("assignee_user_id")).toBe("1");
  expect(new URL(page.url()).searchParams.get("assignee")).toBe("1");

  await page.keyboard.press("KeyN");
  const drawer = page.getByRole("dialog", { name: "مهمة جديدة" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("textbox", { name: "العنوان", exact: true })).toBeFocused();
  // Empty title: inline error, nothing sent.
  await drawer.getByRole("button", { name: "إضافة المهمة" }).click();
  await expect(drawer.getByRole("alert")).toHaveText("العنوان مطلوب");
  expect(api.callsTo("POST", "/api/tasks")).toHaveLength(0);
});

test("filters (status, kind, overdue, search) go to the GET params and the URL", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks");
  await expect(page.getByRole("button", { name: "متابعة عرض باحة", exact: true })).toBeVisible();

  await page.getByTestId("filter-status").click();
  await page.getByRole("option", { name: "منجزة" }).click();
  await closePopover(page);
  await expect(page.getByRole("button", { name: "مكالمة سابقة", exact: true })).toBeVisible();
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.getAll("status")).toEqual(["open", "done"]);

  await page.getByTestId("filter-kind").click();
  await page.getByRole("option", { name: "مكالمة" }).click();
  await closePopover(page);
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.getAll("kind")).toEqual(["call"]);
  await expect(page.getByRole("button", { name: "إرسال ملف التعريف لروافد", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "المتأخرة" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.get("overdue")).toBe("true");
  await expect(page.getByText("لا توجد مهام مطابقة")).toBeVisible(); // k1 (call) is not overdue

  const url = new URL(page.url());
  expect(url.searchParams.getAll("status")).toEqual(["open", "done"]);
  expect(url.searchParams.getAll("kind")).toEqual(["call"]);
  expect(url.searchParams.get("overdue")).toBe("1");

  // The URL alone restores the filters.
  await gotoReady(page, "/tasks?status=all&q=%D8%AF%D9%8A%D9%85%D9%88");
  await expect(page.getByLabel("بحث في المهام")).toHaveValue("ديمو");
  await expect(page.getByRole("button", { name: "تأكيد موعد الديمو", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "متابعة عرض باحة", exact: true })).toHaveCount(0);
  await expect.poll(() => lastCall(api, "GET", "/api/tasks")?.search.get("q")).toBe("ديمو");
  expect(lastCall(api, "GET", "/api/tasks")?.search.getAll("status")).toEqual([]);

  await page.getByRole("button", { name: "مسح التصفية" }).click();
  await expect(page.getByRole("button", { name: "متابعة عرض باحة", exact: true })).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
});

test("row menu snoozes one hour; checkbox completes; menu deletes after confirmation", async ({ page, api, crm }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks");
  await page.getByRole("button", { name: "إجراءات المهمة متابعة عرض باحة" }).click();
  await page.getByRole("menuitem", { name: /^ساعة/ }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k1/snooze").length).toBe(1);
  const until = String((api.callsTo("POST", "/api/tasks/k1/snooze")[0]?.body as { until: string }).until);
  expect(Math.abs(new Date(until).getTime() - (Date.now() + 3600_000))).toBeLessThan(120_000);
  await expect(page.getByText(/أُجّلت إلى/)).toBeVisible();

  await page.getByRole("checkbox", { name: "إنجاز: متابعة عرض باحة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k1/complete").length).toBe(1);
  await expect(page.getByText("تم إنجاز المهمة")).toBeVisible();
  await expect.poll(() => crm.tasks.find((t) => t.id === "k1")?.status).toBe("done");
  await expect(page.getByRole("button", { name: "متابعة عرض باحة", exact: true })).toHaveCount(0); // open-only list refetched

  await page.getByRole("button", { name: "إجراءات المهمة إرسال ملف التعريف لروافد" }).click();
  await page.getByRole("menuitem", { name: "حذف المهمة" }).click();
  const confirm = page.getByRole("dialog", { name: "حذف المهمة؟" });
  await expect(confirm).toContainText("إرسال ملف التعريف لروافد");
  await confirm.getByRole("button", { name: "حذف" }).click();
  await expect.poll(() => api.callsTo("DELETE", "/api/tasks/k2").length).toBe(1);
  await expect(page.getByRole("button", { name: "إرسال ملف التعريف لروافد", exact: true })).toHaveCount(0);
});

test("drawer creates a task linked to a company with the Riyadh due time sent as UTC", async ({ page, api, crm }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks");
  await page.getByRole("button", { name: "مهمة جديدة" }).click();
  const drawer = page.getByRole("dialog", { name: "مهمة جديدة" });
  await drawer.getByRole("textbox", { name: "العنوان", exact: true }).fill("عرض توضيحي لفريق الأفق");
  await drawer.getByLabel("الوصف").fill("التركيز على التسليمات الميدانية");
  await drawer.getByLabel("موعد الاستحقاق").fill("2026-10-20T14:30");
  await drawer.getByRole("combobox", { name: "النوع" }).click();
  await page.getByRole("option", { name: "عرض توضيحي" }).click();
  await drawer.getByRole("combobox", { name: "الشركة" }).click();
  await page.getByPlaceholder("ابحث باسم الشركة…").fill("الأفق");
  await page.getByRole("option").filter({ hasText: "مجموعة الأفق للتطوير" }).click();
  await expect(drawer.getByRole("combobox", { name: "الشركة: مجموعة الأفق للتطوير" })).toBeVisible();
  await drawer.getByRole("button", { name: "إضافة المهمة" }).click();

  await expect.poll(() => api.callsTo("POST", "/api/tasks").length).toBe(1);
  const body = api.callsTo("POST", "/api/tasks")[0]?.body as Record<string, unknown>;
  expect(body).toMatchObject({
    title: "عرض توضيحي لفريق الأفق",
    description: "التركيز على التسليمات الميدانية",
    company_id: "c3",
    kind: "demo",
    priority: "medium",
    due_at: "2026-10-20T11:30:00.000Z",
    assignee_user_id: "1",
    recurrence_rule: null,
  });
  await expect(drawer).toBeHidden();
  await expect(page.getByText("أُضيفت المهمة")).toBeVisible();
  await expect(page.getByRole("button", { name: "عرض توضيحي لفريق الأفق", exact: true })).toBeVisible();
  await expect.poll(() => crm.tasks.some((t) => t.title === "عرض توضيحي لفريق الأفق")).toBe(true);
});

test("drawer edits a task (PATCH) and completes it from the footer", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks");
  await page.getByRole("button", { name: "تأكيد موعد الديمو", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "تعديل المهمة" });
  const title = drawer.getByRole("textbox", { name: "العنوان", exact: true });
  await expect(title).toHaveValue("تأكيد موعد الديمو");
  await expect(drawer.getByRole("combobox", { name: /الشركة: مجموعة الأفق للتطوير/ })).toBeVisible();
  await title.fill("تأكيد موعد الديمو مع م. محمد");
  await drawer.getByRole("combobox", { name: "الأولوية" }).click();
  await page.getByRole("option", { name: "عالية" }).click();
  await drawer.getByRole("combobox", { name: "التكرار" }).click();
  await page.getByRole("option", { name: "أسبوعياً" }).click();
  await drawer.getByRole("button", { name: "حفظ التغييرات" }).click();
  await expect.poll(() => api.callsTo("PATCH", "/api/tasks/k3").length).toBe(1);
  await expect.poll(() => api.callsTo("PATCH", "/api/tasks/k3")[0]?.body).toMatchObject({
    title: "تأكيد موعد الديمو مع م. محمد",
    priority: "high",
    recurrence_rule: "weekly",
    company_id: "c3",
  });
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("button", { name: "تأكيد موعد الديمو مع م. محمد", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "تأكيد موعد الديمو مع م. محمد", exact: true }).click();
  await page.getByRole("dialog", { name: "تعديل المهمة" }).getByRole("button", { name: "إنجاز" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k3/complete").length).toBe(1);
  await expect(page.getByRole("dialog", { name: "تعديل المهمة" })).toBeHidden();
});

test("week view: tasks on their Riyadh day, navigation changes from/to, add prefills 09:30", async ({ page, api, crm }) => {
  loggedIn(api);
  const set = (id: string, due: string) => {
    const t = crm.tasks.find((x) => x.id === id);
    if (t) t.due_at = due;
  };
  set("k1", "2026-10-13T07:00:00Z"); // Tuesday 10:00 Riyadh
  set("k2", "2026-10-11T22:30:00Z"); // Monday 01:30 Riyadh (Sunday in UTC)
  set("k3", "2026-10-15T18:30:00Z"); // Thursday 21:30 Riyadh
  set("k4", "2026-10-14T06:00:00Z"); // done, Wednesday 09:00 Riyadh
  // Pin "today" (Wednesday 30 Sep 2026, week of 27 Sep) so none of the weeks below is the current one: the app drops
  // `week=` for the current week, which made this test depend on the day it ran.
  const today = new Date("2026-09-30T09:00:00+03:00");
  await page.clock.setFixedTime(today);

  await gotoReady(page, "/tasks?view=week&week=2026-10-11");
  await expect(page.getByRole("tab", { name: "أسبوع" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("week-day-2026-10-13").getByRole("button", { name: /متابعة عرض باحة/ })).toBeVisible();
  await expect(page.getByTestId("week-day-2026-10-12").getByRole("button", { name: /إرسال ملف التعريف لروافد/ })).toBeVisible();
  await expect(page.getByTestId("week-day-2026-10-11").getByTestId("week-chip")).toHaveCount(0);
  const thursday = page.getByTestId("week-day-2026-10-15").getByTestId("week-chip");
  await expect(thursday).toContainText("21:30");
  await expect(thursday).toContainText("تأكيد موعد الديمو");
  const done = page.getByTestId("week-day-2026-10-14").getByTestId("week-chip");
  await expect(done.locator(".line-through")).toHaveText("مكالمة سابقة");
  await expect
    .poll(() => {
      const cal = lastCall(api, "GET", "/api/tasks/calendar");
      return [cal?.search.get("from"), cal?.search.get("to"), cal?.search.get("include_done")];
    })
    .toEqual(["2026-10-11", "2026-10-17", "true"]);

  await page.getByRole("button", { name: "الأسبوع التالي" }).click();
  await expect(page).toHaveURL(/week=2026-10-18/);
  await expect.poll(() => lastCall(api, "GET", "/api/tasks/calendar")?.search.get("from")).toBe("2026-10-18");
  await expect.poll(() => lastCall(api, "GET", "/api/tasks/calendar")?.search.get("to")).toBe("2026-10-24");
  await page.getByRole("button", { name: "الأسبوع السابق" }).click();
  await page.getByRole("button", { name: "الأسبوع السابق" }).click();
  await expect(page).toHaveURL(/week=2026-10-04/);
  await expect.poll(() => lastCall(api, "GET", "/api/tasks/calendar")?.search.get("from")).toBe("2026-10-04");
  // Three clicks before React re-renders still move three weeks (through the current week, which has no `week=`).
  await page.getByRole("button", { name: "الأسبوع السابق" }).evaluate((button: HTMLElement) => {
    button.click();
    button.click();
    button.click();
  });
  await expect(page).toHaveURL(/week=2026-09-13/);
  await expect.poll(() => lastCall(api, "GET", "/api/tasks/calendar")?.search.get("from")).toBe("2026-09-13");

  const current = thisWeekStart(today.getTime());
  await page.getByRole("button", { name: "هذا الأسبوع" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/tasks/calendar")?.search.get("from")).toBe(current);
  expect(new URL(page.url()).searchParams.get("week")).toBeNull();
  await expect(page.locator('[aria-current="date"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: "هذا الأسبوع" })).toBeDisabled();

  // "إضافة" on a day: due prefilled 09:30 Riyadh that day.
  await gotoReady(page, "/tasks?view=week&week=2026-10-11");
  await page.getByTestId("week-day-2026-10-14").getByRole("button", { name: /^إضافة مهمة يوم الأربعاء/ }).click();
  const drawer = page.getByRole("dialog", { name: "مهمة جديدة" });
  await expect(drawer.getByLabel("موعد الاستحقاق")).toHaveValue("2026-10-14T09:30");
  await drawer.getByRole("textbox", { name: "العنوان", exact: true }).fill("زيارة موقع المشروع");
  await drawer.getByRole("button", { name: "إضافة المهمة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks").length).toBe(1);
  await expect.poll(() => (api.callsTo("POST", "/api/tasks")[0]?.body as { due_at: string } | undefined)?.due_at).toBe("2026-10-14T06:30:00.000Z");
  await expect(page.getByTestId("week-day-2026-10-14").getByRole("button", { name: /زيارة موقع المشروع/ })).toBeVisible();
});

test("board view: counts per status, complete moves a card to done, cancel PATCHes the status", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/tasks?view=board");
  const open = page.getByTestId("board-column-open");
  const doneCol = page.getByTestId("board-column-done");
  const cancelled = page.getByTestId("board-column-cancelled");
  await expect(open.getByTestId("board-count")).toHaveText("3");
  await expect(doneCol.getByTestId("board-count")).toHaveText("1");
  await expect(cancelled.getByTestId("board-count")).toHaveText("0");
  await expect(page.getByTestId("filter-status")).toHaveCount(0); // the columns are the statuses

  await open.getByRole("button", { name: "نقل «متابعة عرض باحة» إلى منجزة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k1/complete").length).toBe(1);
  await expect(doneCol.getByRole("article", { name: "متابعة عرض باحة" })).toBeVisible();
  await expect(open.getByTestId("board-count")).toHaveText("2");
  await expect(doneCol.getByTestId("board-count")).toHaveText("2");

  await open.getByRole("button", { name: "نقل «إرسال ملف التعريف لروافد» إلى ملغاة" }).click();
  await expect.poll(() => api.callsTo("PATCH", "/api/tasks/k2").length).toBe(1);
  await expect.poll(() => api.callsTo("PATCH", "/api/tasks/k2")[0]?.body).toEqual({ status: "cancelled" });
  await expect(cancelled.getByRole("article", { name: "إرسال ملف التعريف لروافد" })).toBeVisible();

  await doneCol.getByRole("button", { name: "نقل «متابعة عرض باحة» إلى مفتوحة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k1/reopen").length).toBe(1);
  await expect(open.getByRole("article", { name: "متابعة عرض باحة" })).toBeVisible();

  // Mouse drag from مفتوحة to منجزة completes the task. Each phase waits for dnd-kit's Arabic live-region
  // announcement (picked up past the 8 px activation distance, then over منجزة) instead of assuming the sensor kept
  // up; the target column is measured after the pick-up.
  const live = (text: string | RegExp) => page.locator('[id^="DndLiveRegion"]').filter({ hasText: text });
  const card = open.getByRole("article", { name: "تأكيد موعد الديمو" });
  const from = await card.boundingBox();
  if (!from) throw new Error("board not laid out");
  await page.mouse.move(from.x + from.width / 2, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 - 30, from.y + 20, { steps: 4 });
  await expect(live(/بدأ سحب المهمة|فوق عمود مفتوحة/)).toHaveCount(1);
  const to = await doneCol.boundingBox();
  if (!to) throw new Error("board not laid out");
  await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 12 });
  await expect(live("فوق عمود منجزة")).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(() => api.callsTo("POST", "/api/tasks/k3/complete").length).toBe(1);
  await expect(doneCol.getByRole("article", { name: "تأكيد موعد الديمو" })).toBeVisible();
});

baseTest("tasks screen renders its header and an inline error when the CRM API is missing (404)", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/tasks");
  await baseExpect(page.getByRole("heading", { level: 1, name: "المهام والتقويم" })).toBeVisible();
  await baseExpect(page.getByRole("table", { name: "قائمة المهام" }).getByRole("alert")).toBeVisible();
  await page.getByRole("tab", { name: "لوحة" }).click();
  await baseExpect(page.getByTestId("board-column-open").getByRole("alert")).toBeVisible();
  await page.getByRole("tab", { name: "أسبوع" }).click();
  await baseExpect(page.getByRole("region", { name: "تقويم الأسبوع" }).getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "مهمة جديدة" }).click();
  await baseExpect(page.getByRole("dialog", { name: "مهمة جديدة" })).toBeVisible();
});
