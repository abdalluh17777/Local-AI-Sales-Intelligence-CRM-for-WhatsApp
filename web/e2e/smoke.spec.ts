import { expect, gotoPublic, gotoReady, reloadPublic, reloadReady, signIn, test, waitForShell } from "./fixtures";

const NAV_LABELS = [
  "اليوم",
  "صندوق الوارد",
  "الشركات",
  "جهات الاتصال",
  "الصفقات",
  "الحملات",
  "التسلسلات",
  "القوالب",
  "المهام والتقويم",
  "التقارير",
  "الذاكرة والمعرفة",
  "الإعدادات",
];

const SCREENS: [string, string][] = [
  ["/", "اليوم"],
  ["/inbox", "صندوق الوارد"],
  ["/companies", "الشركات"],
  ["/companies/42", "ملف الشركة"],
  ["/contacts", "جهات الاتصال"],
  ["/deals", "الصفقات"],
  ["/campaigns", "الحملات"],
  ["/sequences", "التسلسلات"],
  ["/templates", "القوالب"],
  ["/tasks", "المهام والتقويم"],
  ["/reports", "التقارير"],
  ["/memory", "الذاكرة والمعرفة"],
  ["/settings/general", "الإعدادات"],
];

test("login page renders RTL Arabic with the bundled IBM Plex Sans Arabic font", async ({ page, api }) => {
  const fontRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/fonts/")) fontRequests.push(new URL(r.url()).pathname);
  });
  await gotoPublic(page, "/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "تسجيل الدخول" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  expect(await page.title()).toContain("AI Sales CRM");

  const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(fontFamily).toContain("IBM Plex Sans Arabic");
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((f) => f.family.replace(/"/g, "") === "IBM Plex Sans Arabic" && f.status === "loaded")
      .map((f) => f.weight);
  });
  expect(loaded.length).toBeGreaterThan(0);
  // Served from this origin (public/fonts), never from a CDN.
  expect(fontRequests.some((p) => p.startsWith("/fonts/ibm-plex-sans-arabic-"))).toBe(true);
  await expect.poll(() => api.callsTo("GET", "/api/auth/status").length).toBeGreaterThan(0);
});

test("login shows the API's Arabic error message", async ({ page, api }) => {
  await gotoPublic(page, "/login");
  await page.getByLabel("البريد الإلكتروني").fill(api.state.user.email);
  await page.getByLabel("كلمة المرور").fill("wrong-password");
  await page.getByRole("button", { name: "دخول" }).click();
  await expect(page.getByRole("alert")).toHaveText("البريد الإلكتروني أو كلمة المرور غير صحيحة");
  await expect(page).toHaveURL(/\/login$/);
});

test("first run: needs_bootstrap leads to /setup and creates the admin", async ({ page, api }) => {
  api.state.needsBootstrap = true;
  await gotoPublic(page, "/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "إعداد النظام لأول مرة" })).toBeVisible();

  await page.getByRole("button", { name: "إنشاء الحساب والبدء" }).click();
  await expect(page.getByText("هذا الحقل مطلوب").first()).toBeVisible();

  await page.getByLabel("الاسم").fill("مدير النظام");
  await page.getByLabel("البريد الإلكتروني").fill("owner@example.com");
  await page.getByLabel("كلمة المرور", { exact: true }).fill("s3cret-pass");
  await page.getByLabel("تأكيد كلمة المرور").fill("s3cret-pass");
  await page.getByRole("button", { name: "إنشاء الحساب والبدء" }).click();

  await waitForShell(page); // signed in: the app moves on to the shell
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  await expect.poll(() => api.callsTo("POST", "/api/auth/bootstrap")[0]?.body).toEqual({ name: "مدير النظام", email: "owner@example.com", password: "s3cret-pass" });
});

test("after login the shell shows the 12 navigation items and the shift badge", async ({ page, api }) => {
  await signIn(page, api);
  await expect(page).toHaveURL(/\/$/);
  const nav = page.getByRole("navigation", { name: "القائمة الرئيسية" });
  await expect(nav.getByRole("link")).toHaveText(NAV_LABELS);
  await expect(nav.getByRole("link", { name: "اليوم" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("shift-badge")).toHaveText(/ابدأ وردية/);
  await expect(page.getByTestId("model-dot")).toHaveAttribute("data-tone", "ok");
  await expect(page.getByRole("link", { name: /واتساب WA-1: متصل/ })).toBeVisible();
});

test("unauthenticated deep link goes to /login and returns after sign-in", async ({ page, api }) => {
  await gotoPublic(page, "/settings/users");
  await expect(page).toHaveURL(/\/login\?next=%2Fsettings%2Fusers$/);
  await signIn(page, api, page.url());
  await expect(page).toHaveURL(/\/settings\/users$/);
  await expect(page.getByRole("table", { name: "المستخدمون" })).toContainText("سارة");
});

test("start and end shift call the shift endpoints and update the badge", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/");
  const panel = page.getByRole("region", { name: "الوردية" });
  await expect(panel.getByText("ردّت شركة ريحان وتنتظر عرض السعر غداً")).toBeVisible(); // previous handover note

  await panel.getByRole("button", { name: "ابدأ وردية" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/shifts/start").length).toBe(1);
  await expect(page.getByTestId("shift-badge")).toContainText("وردية: عبدالله");
  await expect(page.getByTestId("shift-badge-elapsed")).toHaveText("00:00");

  await panel.getByLabel("ملاحظة التسليم").fill("تمت متابعة ثلاث شركات");
  await panel.getByRole("button", { name: "إنهاء الوردية" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/shifts/7/end").length).toBe(1);
  await expect.poll(() => api.callsTo("POST", "/api/shifts/7/end")[0]?.body).toEqual({ handover_note: "تمت متابعة ثلاث شركات" });
  await expect(page.getByTestId("shift-badge")).toHaveText(/ابدأ وردية/);
});

test("shift badge shows the operator and elapsed hh:mm of a running shift", async ({ page, api }) => {
  api.state.loggedIn = true;
  api.state.shift = {
    id: "9",
    user_id: "1",
    user_name: "عبدالله",
    started_at: new Date(Date.now() - (2 * 60 + 14) * 60_000).toISOString(),
    ended_at: null,
    handover_note: null,
    ai_summary_json: null,
  };
  await gotoReady(page, "/inbox");
  await expect(page.getByTestId("shift-badge-elapsed")).toHaveText("02:14");
  await page.getByTestId("shift-badge").click();
  const sheet = page.getByRole("dialog", { name: "الوردية" });
  await expect(sheet.getByTestId("shift-user")).toHaveText("عبدالله");
  await expect(sheet.getByRole("button", { name: "إنهاء الوردية" })).toBeVisible();
});

test("Today KPI tiles say 'غير متاح بعد' while /api/today is missing, and show numbers when it exists", async ({
  page,
  api,
}) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/");
  const kpis = page.getByRole("region", { name: "مؤشرات اليوم" });
  await expect(kpis.getByRole("group")).toHaveCount(5);
  await expect(kpis.getByText("غير متاح بعد")).toHaveCount(5);

  api.state.today = { awaiting_replies: 4, followups_today: 7, overdue: 1, scheduled_today: 25, reply_rate_7d: 0.183 };
  await reloadReady(page);
  await expect(kpis.getByRole("group", { name: "ردود تنتظر" })).toContainText("4");
  await expect(kpis.getByRole("group", { name: "معدل الرد 7 أيام" })).toContainText("18.3");
  await expect(kpis.getByText("غير متاح بعد")).toHaveCount(0);
});

test("settings › general saves business_hours with PUT /api/settings/business_hours", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/settings");
  await expect(page).toHaveURL(/\/settings\/general$/);
  const hours = page.getByTestId("settings-hours");
  await expect(hours.getByRole("button", { name: "الأحد" })).toHaveAttribute("aria-pressed", "true");
  await expect(hours.getByRole("button", { name: "السبت" })).toHaveAttribute("aria-pressed", "false");

  await hours.getByRole("button", { name: "السبت" }).click();
  await hours.getByLabel("من", { exact: true }).fill("08:00");
  await hours.getByRole("button", { name: "حفظ" }).click();

  await expect(hours.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => api.callsTo("PUT", "/api/settings/business_hours")).toHaveLength(1);
  const puts = api.callsTo("PUT", "/api/settings/business_hours");
  expect(puts[0]?.body).toEqual({
    value: { days: [0, 1, 2, 3, 4, 6], start: "08:00", end: "16:30", timezone: "Asia/Riyadh" },
  });

  // Validation: end before start is refused in Arabic, nothing is sent.
  await hours.getByLabel("إلى", { exact: true }).fill("07:00");
  await hours.getByRole("button", { name: "حفظ" }).click();
  await expect(hours.getByText("يجب أن يكون وقت النهاية بعد وقت البداية")).toBeVisible();
  expect(api.callsTo("PUT", "/api/settings/business_hours")).toHaveLength(1);
});

test("settings › sending saves the sending policy and opt-out keywords", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/settings/sending");
  const policy = page.getByTestId("settings-sending");
  await policy.getByLabel("الحد اليومي بعد الإحماء").fill("60");
  await policy.getByRole("switch", { name: "مفتاح الإيقاف الفوري" }).click();
  await policy.getByRole("button", { name: "حفظ" }).click();
  await expect(policy.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => api.callsTo("PUT", "/api/settings/sending_policy").length).toBe(1);
  const [put] = api.callsTo("PUT", "/api/settings/sending_policy");
  expect(put?.body).toMatchObject({ value: { steady_cap: 60, kill_switch: true, min_gap_seconds: 90 } });
  expect(Object.keys((put?.body as { value: object }).value).sort()).toEqual(
    [
      "consecutive_failures_pause",
      "dedupe_days",
      "followup_after_read_days",
      "followup_after_send_days",
      "jitter_pct",
      "kill_switch",
      "min_gap_seconds",
      "no_links_first",
      "steady_cap",
      "typing_max_s",
      "typing_min_s",
      "warmup",
    ].sort(),
  );

  const optOut = page.getByTestId("settings-optout");
  await optOut.getByLabel("كلمة جديدة").fill("إلغاء");
  await optOut.getByLabel("كلمة جديدة").press("Enter");
  await optOut.getByRole("button", { name: "حفظ" }).click();
  await expect(optOut.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => api.callsTo("PUT", "/api/settings/opt_out_keywords")[0]?.body).toEqual({ value: ["توقف", "stop", "إلغاء"] });
});

test("settings › users creates a user and resets a password", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/settings/users");
  await page.getByRole("button", { name: "إضافة مستخدم" }).click();
  const dialog = page.getByRole("dialog", { name: "إضافة مستخدم" });
  await dialog.getByLabel("الاسم").fill("خالد");
  await dialog.getByLabel("البريد الإلكتروني").fill("khaled@example.com");
  await dialog.getByLabel("كلمة المرور").fill("operator-pass");
  await dialog.getByRole("button", { name: "إضافة" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => api.callsTo("POST", "/api/users")[0]?.body).toEqual({
    name: "خالد",
    email: "khaled@example.com",
    password: "operator-pass",
    role: "operator",
  });
  await expect(page.getByRole("table", { name: "المستخدمون" })).toContainText("خالد");

  await page.getByRole("button", { name: "إجراءات سارة" }).click();
  await page.getByRole("menuitem", { name: "إعادة تعيين كلمة المرور" }).click();
  const reset = page.getByRole("dialog", { name: "إعادة تعيين كلمة المرور" });
  await reset.getByLabel("كلمة المرور الجديدة").fill("new-pass-123");
  await reset.getByLabel("تأكيد كلمة المرور").fill("new-pass-123");
  await reset.getByRole("button", { name: "حفظ" }).click();
  await expect(reset).toBeHidden();
  await expect.poll(() => api.callsTo("PATCH", "/api/users/2")[0]?.body).toEqual({ password: "new-pass-123" });
  await expect(page.getByRole("table", { name: "سجل الورديات" })).toContainText("سارة");
});

test("Ctrl+K opens the palette, shows grouped search results and navigates", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  await page.keyboard.press("Control+KeyK");
  const palette = page.getByRole("dialog", { name: "البحث ولوحة الأوامر" });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("group", { name: "الإجراءات" })).toBeVisible();

  await palette.getByRole("combobox").fill("ريحان");
  await expect(palette.getByRole("group", { name: "الشركات" })).toContainText("شركة ريحان العقارية");
  await expect(palette.getByRole("group", { name: "جهات الاتصال" })).toContainText("محمد العتيبي");
  await expect(palette.getByRole("group", { name: "الرسائل" }).locator("mark")).toHaveText("ريحان");
  await expect.poll(() => api.callsTo("GET", "/api/search").at(-1)?.search.get("q")).toBe("ريحان");
  const search = api.callsTo("GET", "/api/search").at(-1);
  expect(search?.search.get("kinds")).toBe("companies,contacts,messages");

  await palette.getByRole("group", { name: "الشركات" }).getByRole("option", { name: /شركة ريحان العقارية/ }).click();
  await expect(page).toHaveURL(/\/companies\/42$/);
  await expect(palette).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "ملف الشركة" })).toBeVisible();
});

test("theme switch sets data-theme and remembers it", async ({ page, api }) => {
  await gotoPublic(page, "/login");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "auto");
  await page.getByRole("button", { name: /تغيير المظهر/ }).click();
  await page.getByRole("menuitemradio", { name: "داكن" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(darkBg).toBe("rgb(17, 17, 19)");

  await reloadPublic(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  // Same control inside the shell's user menu.
  api.state.loggedIn = true;
  await gotoReady(page, "/");
  await page.getByTestId("user-menu").click();
  await page.getByRole("menuitemradio", { name: "فاتح" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("unknown routes show the Arabic 404 page inside the shell", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/no-such-page");
  await expect(page.getByTestId("not-found")).toContainText("الصفحة غير موجودة");
  await page.getByRole("link", { name: "العودة إلى اليوم" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();

  await gotoReady(page, "/settings/no-such-section");
  await expect(page.getByTestId("not-found")).toBeVisible();
});

test("notifications: unread count, live event toast and mark read", async ({ page, api }) => {
  api.state.loggedIn = true;
  api.state.notifications = [
    {
      id: "1",
      kind: "reply",
      title: "رد جديد من شركة ريحان",
      body: "نرغب في عرض تجريبي",
      link: "/inbox",
      read_at: null,
      created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
    {
      id: "2",
      kind: "task",
      title: "متابعة مستحقة",
      body: null,
      link: null,
      read_at: null,
      created_at: new Date(Date.now() - 50 * 60_000).toISOString(),
    },
  ];
  await gotoReady(page, "/");
  await expect(page.getByRole("button", { name: "الإشعارات، 2 غير مقروءة" })).toBeVisible();

  const live = {
    id: "3",
    kind: "campaign",
    title: "توقفت الحملة مؤقتاً",
    body: "انقطع اتصال WA-1",
    link: "/campaigns",
    read_at: null,
    created_at: new Date().toISOString(),
  };
  api.state.notifications.unshift(live);
  await api.sendLive("notification", live);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "توقفت الحملة مؤقتاً" })).toBeVisible();
  await expect(page.getByTestId("bell-count")).toHaveText("3");

  await page.getByRole("button", { name: "الإشعارات، 3 غير مقروءة" }).click();
  await page.getByRole("button", { name: "تعليم كمقروء: متابعة مستحقة" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/notifications/2/read").length).toBe(1);
  await expect(page.getByTestId("bell-count")).toHaveText("2");
});

test("keyboard: [ collapses the sidebar, g then c opens companies, ? opens the shortcuts sheet", async ({ page, api }) => {
  api.state.loggedIn = true;
  await gotoReady(page, "/");
  const nav = page.getByRole("navigation", { name: "القائمة الرئيسية" });
  await expect(nav).not.toHaveAttribute("data-collapsed", "true");
  await page.keyboard.press("BracketLeft");
  await expect(nav).toHaveAttribute("data-collapsed", "true");
  await reloadReady(page);
  await expect(nav).toHaveAttribute("data-collapsed", "true"); // remembered
  await page.keyboard.press("BracketLeft");
  await expect(nav).not.toHaveAttribute("data-collapsed", "true");

  await page.keyboard.press("KeyG");
  await page.keyboard.press("KeyC");
  await expect(page).toHaveURL(/\/companies$/);
  await expect(page.getByRole("heading", { level: 1, name: "الشركات" })).toBeVisible();

  await page.keyboard.press("Shift+Slash");
  await expect(page.getByRole("dialog", { name: "اختصارات لوحة المفاتيح" })).toBeVisible();
});

// One test per screen: each has its own time budget (playwright.config.ts), so a slow machine cannot
// time out the whole walk; the console-error guard of the fixtures still runs for every screen.
for (const [path, title] of SCREENS) {
  test(`screen ${path} renders its Arabic header «${title}»`, async ({ page, api }) => {
    api.state.loggedIn = true;
    await gotoReady(page, path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  });
}

test("at 390 px the shell has no horizontal scroll and the navigation drawer works", async ({ page, api }) => {
  api.state.loggedIn = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "فتح القائمة" }).click();
  const drawer = page.getByRole("dialog", { name: "القائمة الرئيسية" });
  await expect(drawer.getByRole("link")).toHaveCount(12);
  await drawer.getByRole("link", { name: "القوالب" }).click();
  await expect(page).toHaveURL(/\/templates$/);
  await expect(drawer).toBeHidden();
});
