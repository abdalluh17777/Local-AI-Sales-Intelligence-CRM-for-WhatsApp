// Shell: notification kinds, gateway health (degraded / token mismatch, phones from
// /api/wa/accounts), sidebar badges from /api/today/badges, PageHeader at 390 px, login 429, offline banner.

import { expect, gotoReady, loggedIn, reloadReady, signIn, testBase, testWa } from "./ext-fixtures";

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

testBase("notifications: fix-round kinds get Arabic labels and icons, phones in LTR islands, deep links", async ({ page, api }) => {
  loggedIn(api);
  api.state.notifications = [
    {
      id: "n1",
      kind: "inbox.opt_out_suspected",
      title: "طلب إلغاء محتمل",
      body: "+966552223333 («إلغاء»): ممكن إلغاء الاجتماع وتأجيله؟",
      link: null,
      read_at: null,
      created_at: iso(2),
    },
    { id: "n2", kind: "campaign.unknown_delivery", title: "تحقق من آخر رسالة قبل التوقف", body: "توقف الإرسال أثناء 1 رسالة", link: "/campaigns", read_at: null, created_at: iso(5) },
    { id: "n3", kind: "wa.connecting_stuck", title: "واتساب يحاول الاتصال منذ 30 دقيقة: WA-1", body: null, link: "/settings/whatsapp", read_at: null, created_at: iso(30) },
    { id: "n4", kind: "wa.gateway_secrets", title: "أُنشئ ملف الأسرار من جديد والبوابة تعمل", body: "أعد تشغيل بوابة واتساب", link: "/settings/whatsapp", read_at: null, created_at: iso(60) },
  ];
  await gotoReady(page, "/");
  await page.getByRole("button", { name: /الإشعارات، 4 غير مقروءة/ }).click();
  const items = page.getByTestId("notification");
  await expect(items).toHaveCount(4);
  const kinds = page.getByTestId("notification-kind");
  await expect(kinds).toHaveText(["طلب إلغاء محتمل", "تسليم غير مؤكد", "واتساب لا يتصل", "أسرار البوابة"]);
  const suspected = items.filter({ hasText: "ممكن إلغاء الاجتماع" });
  await expect(suspected.locator('bdi[dir="ltr"]')).toHaveText("+966552223333");
  await expect(suspected.locator("svg").first()).toBeVisible();
  // No link from the API: the kind's default screen (the suspected opt-outs of the inbox).
  await suspected.getByRole("button").first().click();
  await expect(page).toHaveURL(/\/inbox\?intent=suspected_opt_out$/);
});

testWa("health: a degraded gateway turns the WhatsApp dot amber with the reason; a token mismatch is red with a banner", async ({ page, api }) => {
  loggedIn(api);
  const gateway = (status: string, extra: Record<string, unknown>) => {
    api.state.health = {
      ...api.state.health,
      components: {
        ollama: { status: "ok", loaded: true, on_gpu: true, model: "crm-assistant" },
        // /health has no phones any more (no session needed): the tooltip takes them from /api/wa/accounts.
        gateway: { status, reachable: true, accounts: [{ id: "wa1", label: "WA-1", status: "connected", state: "connected", sends_today: 4, daily_cap: 30 }], ...extra },
      },
    };
  };
  gateway("degraded", { reason: "webhook_failing", message_ar: "تتعثر الأحداث الواردة من البوابة إلى النظام" });
  await gotoReady(page, "/");
  const dot = page.getByTestId("wa-dot");
  await expect(dot).toHaveAttribute("data-tone", "warn");
  await dot.hover();
  const tip = page.getByTestId("wa-tooltip");
  await expect(tip).toContainText("تتعثر الأحداث الواردة من البوابة إلى النظام");
  await expect(tip.locator('bdi[dir="ltr"]').filter({ hasText: "+966500000001" })).toHaveCount(1);
  await expect(page.locator("[data-banner]")).toHaveCount(0); // degraded: no banner

  gateway("error", { reason: "token_mismatch" });
  await reloadReady(page);
  await expect(page.getByTestId("wa-dot")).toHaveAttribute("data-tone", "bad");
  const banner = page.locator('[data-banner="whatsapp"]');
  await expect(banner).toContainText("بوابة واتساب: البوابة تستخدم رمزاً مختلفاً عن النظام: أعد تشغيل بوابة واتساب.");
  await expect(banner.getByRole("link", { name: "تفاصيل" })).toHaveAttribute("href", "/settings/whatsapp");
});

testBase("sidebar badges come from /api/today/badges, refresh on a live event, and are absent when the API has none", async ({ page, api, ext }) => {
  loggedIn(api);
  await gotoReady(page, "/");
  const nav = page.getByRole("navigation", { name: "القائمة الرئيسية" });
  await expect(nav.getByTestId("badge-today")).toContainText("5");
  await expect(nav.getByTestId("badge-unread")).toContainText("3");
  const attention = nav.getByTestId("badge-attention");
  await expect(attention).toContainText("1");
  await expect(attention).toHaveAttribute("data-tone", "bad");
  await expect(attention).toContainText("1 يحتاج انتباه");
  await expect(nav.getByTestId("badge-overdue")).toHaveAttribute("data-tone", "warn");

  ext.badges = { today: 6, overdue: 0, inbox_unread: 4, needs_attention: 0 };
  await api.sendLive("inbox.message", { conversation_id: "77", message_id: "m99", direction: "inbound" });
  await expect(nav.getByTestId("badge-unread")).toContainText("4");
  await expect(nav.getByTestId("badge-attention")).toHaveCount(0);
  await expect(nav.getByTestId("badge-overdue")).toHaveCount(0);

  ext.badges = null; // an API without the endpoint: 404 → no badges, no errors
  await reloadReady(page);
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  await expect(nav.getByTestId("badge-today")).toHaveCount(0);
});

testWa("PageHeader at 390 px: the actions wrap under the title and the page never scrolls sideways", async ({ page, api }) => {
  loggedIn(api);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/campaigns/c1");
  const header = page.getByTestId("page-header").first();
  await expect(header.getByRole("heading", { level: 1 })).toBeVisible();
  const actions = header.getByTestId("page-header-actions");
  await expect(actions.getByRole("button").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const title = await header.getByRole("heading", { level: 1 }).boundingBox();
  const box = await actions.boundingBox();
  expect(title && box && box.y >= title.y + title.height - 1).toBe(true); // second row
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
});

testBase("login: 429 too_many_attempts shows the minutes left and keeps the button disabled", async ({ page, api }) => {
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      headers: { "Retry-After": "290" },
      body: JSON.stringify({ error: { code: "too_many_attempts", message_ar: "محاولات دخول كثيرة", detail: { retry_after_seconds: 290 } } }),
    }),
  );
  await signIn(page, api, "/login", { ready: false }); // the sign-in is refused: no shell
  await expect(page.getByTestId("login-error")).toHaveText("محاولات دخول كثيرة. حاول مرة أخرى بعد 5 دقيقة.");
  await expect(page.getByRole("button", { name: "دخول" })).toBeDisabled();
});

testBase("offline: a banner says WhatsApp cannot send until the connection is back", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  // The browser's own signal (navigator.onLine + the offline/online events). context.setOffline would also cut the
  // mocked API and the fake WebSocket; the banner only depends on the signal.
  const setOnline = (online: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value });
      window.dispatchEvent(new Event(value ? "online" : "offline"));
    }, online);
  await setOnline(false);
  const banner = page.locator('[data-banner="offline"]');
  await expect(banner).toContainText("لا يوجد اتصال بالإنترنت");
  await setOnline(true);
  await expect(banner).toHaveCount(0);
});
