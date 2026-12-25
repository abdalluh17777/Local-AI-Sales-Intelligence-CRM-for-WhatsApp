import { expect, gotoReady, loggedIn, reloadReady, test } from "./crm-fixtures";

test.describe("اليوم", () => {
  test("lanes show due, overdue and new-to-contact items; the replies lane says «غير متاح بعد» without the WhatsApp module", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/");
    await expect(page.getByTestId("lane-due").getByTestId("today-card-task")).toContainText("متابعة عرض باحة");
    await expect(page.getByTestId("lane-overdue").getByTestId("today-card-task")).toContainText(
      "إرسال ملف التعريف لروافد",
    );
    await expect(page.getByTestId("lane-fresh").getByTestId("today-card-company").first()).toBeVisible();
    await expect(page.getByTestId("lane-replies-unavailable")).toContainText("غير متاح بعد");
    // KPI tiles from /api/today (WhatsApp ones stay "غير متاح بعد" while /api/today/inbox is missing).
    const kpis = page.getByRole("region", { name: "مؤشرات اليوم" });
    await expect(kpis.getByRole("group", { name: "متابعات اليوم" })).toContainText("1");
    await expect(kpis.getByRole("group", { name: "متأخرة" })).toContainText("1");
    await expect(kpis.getByRole("group", { name: "ردود تنتظر" })).toContainText("غير متاح بعد");
    // The AI digest card is hidden while /api/ai/digest answers 503.
    await expect(page.getByTestId("digest-card")).toHaveCount(0);
  });

  test("keyboard: J focuses the first card, S hides it for today and «إظهار المخفي» brings it back", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/");
    const due = page.getByTestId("lane-due").getByTestId("today-card-task");
    await expect(due).toHaveCount(1);
    await page.keyboard.press("KeyJ"); // the replies lane is unavailable, so the first card is the due task
    await expect(due).toBeFocused();
    await expect(due).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("KeyS");
    await expect(due).toHaveCount(0);
    await expect(page.getByTestId("lane-due")).toContainText("لا توجد متابعات مستحقة اليوم");

    // Remembered for today (localStorage) across a reload.
    await reloadReady(page);
    await expect(page.getByTestId("lane-overdue").getByTestId("today-card-task")).toHaveCount(1);
    await expect(page.getByTestId("lane-due").getByTestId("today-card-task")).toHaveCount(0);
    await page.getByRole("button", { name: "إظهار المخفي (1)" }).click();
    await expect(page.getByTestId("lane-due").getByTestId("today-card-task")).toHaveCount(1);
  });

  test("keyboard: Z opens the snooze picker on a task and 1 snoozes it by an hour", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/");
    const card = page.getByTestId("lane-overdue").getByTestId("today-card-task");
    await card.focus();
    await page.keyboard.press("KeyZ");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /غداً 09:30/ })).toBeVisible();
    const before = Date.now();
    await page.keyboard.press("Digit1");
    await expect.poll(() => api.callsTo("POST", "/api/tasks/k2/snooze").length).toBe(1);
    const until = new Date(
      String((api.callsTo("POST", "/api/tasks/k2/snooze")[0]?.body as { until: string }).until),
    ).getTime();
    expect(until - before).toBeGreaterThan(55 * 60_000);
    expect(until - before).toBeLessThan(65 * 60_000);
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "أُجّلت إلى" })).toBeVisible();
  });

  test("keyboard: A completes a task; on a new company it opens the campaign wizard for it; Enter opens the company", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/");
    await page.getByTestId("lane-due").getByTestId("today-card-task").focus();
    await page.keyboard.press("KeyA");
    await expect.poll(() => api.callsTo("POST", "/api/tasks/k1/complete").length).toBe(1);

    const company = page.getByTestId("lane-fresh").getByTestId("today-card-company").first();
    const name = (await company.getAttribute("aria-label")) ?? "";
    await company.focus();
    await page.keyboard.press("KeyA");
    await expect(page).toHaveURL(/\/campaigns\/new\?company_ids=c\d+$/);

    await page.goBack();
    await page.getByTestId("lane-fresh").getByTestId("today-card-company").first().focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/companies\/c\d+$/);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  });

  test("replies lane and digest card when WhatsApp and the AI are available", async ({ page, api, crm }) => {
    loggedIn(api);
    crm.todayInbox = {
      replies_waiting: [
        {
          id: "cv1",
          wa_account_id: "wa1",
          wa_jid: "966551234567@s.whatsapp.net",
          phone: "+966551234567",
          state: "replied",
          company_id: "c1",
          company_name: "شركة باحة المشاريع للتطوير العقاري",
          contact_id: "p1",
          contact_name: "محمد العتيبي",
          contact_channel_id: "ch1",
          is_unknown: false,
          unread_count: 2,
          last_inbound_at: new Date().toISOString(),
          last_outbound_at: null,
          last_activity_at: new Date().toISOString(),
          awaiting_until: null,
          assigned_user_id: null,
          intent: "interested",
          last_message: {
            id: "m1",
            body: "نعم مهتمون بعرض تجريبي",
            direction: "inbound",
            status: "read",
            occurred_at: new Date().toISOString(),
          },
          created_at: new Date().toISOString(),
        },
      ],
      awaiting_count: 3,
      scheduled_today: 12,
      sent_today: 4,
      reply_rate_7d: 0.25,
    };
    crm.digest = "## ملخص اليوم\n- **3** متابعات مستحقة\n- ردّ محمد العتيبي ويطلب عرضاً";
    await gotoReady(page, "/");
    const reply = page.getByTestId("lane-replies").getByTestId("today-card-conversation");
    await expect(reply).toContainText("محمد العتيبي");
    await expect(reply).toContainText("مهتم");
    await expect(reply).toContainText("نعم مهتمون بعرض تجريبي");
    const kpis = page.getByRole("region", { name: "مؤشرات اليوم" });
    await expect(kpis.getByRole("group", { name: "ردود تنتظر" })).toContainText("1");
    await expect(kpis.getByRole("group", { name: "رسائل مجدولة اليوم" })).toContainText("12");
    await expect(kpis.getByRole("group", { name: "معدل الرد 7 أيام" })).toContainText("25");
    const digest = page.getByTestId("digest-card");
    await expect(digest.getByText("ملخص اليوم", { exact: true })).toBeVisible();
    await expect(digest.locator("strong")).toHaveText("3");
    await reply.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/inbox\/cv1$/);
  });
});
