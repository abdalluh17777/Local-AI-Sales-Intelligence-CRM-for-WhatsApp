// صندوق الوارد — list, thread, composer, proofread, AI cards, unknown numbers, keyboard, live updates.

import { expect, gotoReady, lastCall, loggedIn, test } from "./wa-fixtures";
import { message, suggestion } from "./wa-mock/state";

test("inbox list and thread: intent chips, unread, unknown lane, ticks, media, quotes, reactions; mark read", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox");
  await expect(page.getByRole("heading", { level: 1, name: "صندوق الوارد" })).toBeVisible();
  const list = page.getByTestId("conversation-list");
  const row = list.getByTestId("conv-77");
  await expect(row).toContainText("شركة ريحان العقارية");
  await expect(row).toContainText("مهتم، أرسلوا التفاصيل والأسعار");
  await expect(row.locator("[data-intent=interested]")).toContainText("مهتم");
  await expect(row.getByLabel("2 غير مقروءة")).toBeVisible();
  await expect(list.getByTestId("conv-79")).toContainText("م. خالد");
  await expect(list.getByTestId("unknown-lane")).toContainText("رقم غير معروف (1)");
  // Outbound last message shows its ticks in the list.
  await expect(list.getByTestId("conv-78").locator("[data-tick=read]")).toBeVisible();

  await row.click();
  await expect(page).toHaveURL(/\/inbox\/77$/);
  const thread = page.getByTestId("thread");
  await expect(thread.getByTestId("thread-title")).toHaveText("شركة ريحان العقارية");
  await expect(thread.getByTestId("msg-m1").locator("[data-tick=read]")).toBeVisible();
  await expect(thread.getByTestId("msg-m2").locator("[data-tick=delivered]")).toBeVisible();
  await expect(thread.getByTestId("msg-m3").locator("[data-tick=failed]")).toBeVisible();
  await expect(thread.getByTestId("msg-m3")).toContainText("فشل الإرسال: fake-failure");
  await expect(thread.getByTestId("msg-m2").getByTestId("media-row")).toHaveAttribute("data-kind", "image");
  await expect(thread.getByTestId("msg-m3").getByTestId("media-row")).toContainText("quote.pdf");
  await expect(thread.getByTestId("msg-m5").getByTestId("quoted")).toContainText("السلام عليكم م. محمد");
  await expect(thread.getByTestId("msg-m4").getByRole("list", { name: "التفاعلات" })).toContainText("👍");
  await expect(thread.getByTestId("msg-m5")).toHaveAttribute("data-direction", "in");
  await expect(thread.getByTestId("msg-m1")).toHaveAttribute("data-direction", "out");
  await expect(thread.getByTestId("day-separator").first()).toBeVisible();
  await expect(thread.getByTestId("day-separator").last()).toHaveText("اليوم");
  await expect.poll(() => api.callsTo("POST", "/api/conversations/77/read").length).toBe(1);
  await expect(row.getByLabel("2 غير مقروءة")).toBeHidden();

  // Side panel: company, contact with verified channel, deal, task.
  const side = page.getByTestId("side-panel");
  await expect(side.getByTestId("company-card")).toContainText("A1");
  await expect(side.getByTestId("contact-card")).toContainText("متحقق على واتساب");
  await expect(side.getByTestId("contact-card")).toContainText("صاحب قرار");
  await expect(side.getByTestId("deal-chip")).toContainText("اشتراك احترافي — ريحان");
  await expect(side).toContainText("الاتصال بمحمد العتيبي");
});

test("composer: Ctrl+Enter sends, out-of-hours warning toast, retry of a failed message", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.sendWarnings = ["خارج ساعات العمل"];
  wa.messages.push(message("m60", "77", { body: "هل وصلكم الملف؟", status: "failed", error: "not_connected", occurred_at: new Date(Date.now() - 5 * 60_000).toISOString() }));
  await gotoReady(page, "/inbox/77");
  const input = page.getByTestId("composer-input");
  await input.fill("شكراً لكم، سأرسل العرض الآن");
  await input.press("Shift+Enter");
  await input.pressSequentially("مع التحية");
  await input.press("Control+Enter");
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/77/messages")?.body).toEqual({
    text: "شكراً لكم، سأرسل العرض الآن\nمع التحية",
    attachment_id: null,
  });
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "خارج ساعات العمل" })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("thread")).toContainText("مع التحية");

  await expect(page.getByTestId("msg-m3").getByRole("button", { name: "إعادة الإرسال" })).toBeHidden(); // media: no blind resend
  await page.getByTestId("msg-m60").getByRole("button", { name: "إعادة الإرسال" }).click();
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/77/messages")?.body).toMatchObject({ text: "هل وصلكم الملف؟" });
});

test("composer: 409 opted_out shows the inline notice; an opted-out conversation is locked", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.optedOut.add("78");
  await gotoReady(page, "/inbox/78");
  await page.getByTestId("composer-input").fill("متابعة");
  await page.getByTestId("send").click();
  await expect(page.getByTestId("opted-out-notice")).toContainText("ألغى هذا العميل الاشتراك");
  await expect(page.getByTestId("send")).toBeDisabled();

  await gotoReady(page, "/inbox/80");
  await expect(page.getByTestId("opted-out-notice")).toBeVisible();
  await expect(page.getByTestId("composer-input")).toBeDisabled();
});

test("proofread: diff with changes, accept replaces the composer text", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox/77");
  const input = page.getByTestId("composer-input");
  await input.fill("نرسل لكم الاسعار اليوم");
  await page.getByTestId("proofread").click();
  const panel = page.getByTestId("proofread-panel");
  await expect(panel.getByTestId("proofread-diff").locator("del")).toHaveText(["الاسعار"]);
  await expect(panel.getByTestId("proofread-diff").locator("ins")).toHaveText(["الأسعار"]);
  await expect(panel.getByTestId("proofread-changes")).toContainText("همزة القطع");
  await expect.poll(() => lastCall(api, "POST", "/api/ai/proofread")?.body).toMatchObject({ text: "نرسل لكم الاسعار اليوم", conversation_id: "77", purpose: "reply" });
  await panel.getByRole("button", { name: "اعتماد التصحيح" }).click();
  await expect(input).toHaveValue("نرسل لكم الأسعار اليوم");
  await expect(panel).toBeHidden();
});

test("AI cards: use a reply (accepted with final_text on send), edit, reject with reason, apply updates, add contact", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox/77");
  const ai = page.getByTestId("ai-panel");
  await expect(ai.getByTestId("ai-triage")).toContainText("العميل مهتم ويطلب التفاصيل والأسعار");
  await expect(ai.getByTestId("ai-reply-s1")).toContainText("إرسال التفاصيل");

  // Use reply 1 → composer, send → suggestion accepted with the final text.
  await ai.getByTestId("ai-reply-s1").getByRole("button", { name: "استخدام" }).click();
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveValue(/يسعدنا اهتمامكم/);
  await expect(input).toBeFocused();
  await input.press("End");
  await input.pressSequentially(" شكراً");
  await page.getByTestId("send").click();
  await expect.poll(() => lastCall(api, "POST", "/api/ai/suggestions/s1/accept")?.body).toEqual({
    final_text: "أهلاً م. محمد، يسعدنا اهتمامكم. أرسل لكم الآن ملخص المنصة، ومتى يناسبكم عرض توضيحي قصير؟ شكراً",
  });
  await expect(ai.getByTestId("ai-reply-s1")).toBeHidden();

  // Edit reply 2 inline, then use the edited text.
  const r2 = ai.getByTestId("ai-reply-s2");
  await r2.getByRole("button", { name: "تعديل" }).click();
  await r2.getByRole("textbox").fill("هل يناسبكم اتصال قصير بعد غد؟");
  await r2.getByRole("button", { name: "استخدام النص المعدّل" }).click();
  await expect(input).toHaveValue("هل يناسبكم اتصال قصير بعد غد؟");

  // Reject reply 3 with a reason.
  await ai.getByTestId("ai-reply-s3").getByRole("button", { name: /^رفض/ }).click();
  await page.getByLabel("سبب الرفض (اختياري)").fill("لا نذكر الأسعار قبل العرض");
  await page.getByRole("button", { name: "تأكيد الرفض" }).click();
  await expect.poll(() => lastCall(api, "POST", "/api/ai/suggestions/s3/reject")?.body).toEqual({ reason: "لا نذكر الأسعار قبل العرض" });

  // Record update: uncheck the task, apply the rest.
  const upd = ai.getByTestId("ai-update-s4");
  await expect(upd).toContainText("المرحلة: تم التواصل ← مؤهل");
  await expect(upd).toContainText("متابعة بعد 2 يوم");
  await upd.getByRole("checkbox").nth(2).click();
  await upd.getByRole("button", { name: "اعتماد المحدد" }).click();
  await expect.poll(() => lastCall(api, "POST", "/api/ai/suggestions/s4/accept")?.body).toEqual({
    apply: { lifecycle_stage: true, next_followup_days: true, tasks: false },
  });

  // New contact.
  const contact = ai.getByTestId("ai-contact-s5");
  await expect(contact).toContainText("خالد الشمري");
  await expect(contact).toContainText("+966551239999");
  await contact.getByRole("button", { name: "إضافة" }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "أُضيفت جهة الاتصال «خالد الشمري»" })).toBeVisible();
  await expect.poll(() => lastCall(api, "POST", "/api/ai/suggestions/s5/accept")?.body).toEqual({ apply: { new_contact: true } });
});

test("AI: live ai.suggestion shows new cards; analyze now, thread summary and ask-memory", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.suggestions = [];
  await gotoReady(page, "/inbox/78");
  const ai = page.getByTestId("ai-panel");
  await expect(ai).toContainText("لا توجد اقتراحات معلقة");

  wa.suggestions.push(
    suggestion("s9", "reply", { label: "عرض موعد", text: "هل يناسبكم الأحد القادم؟", flags: [] }, { conversation_id: "78", company_id: "43", contact_id: "10" }),
  );
  await api.sendLive("ai.suggestion", { conversation_id: "78", intent: "wants_demo", suggestion_ids: ["s9"] });
  await expect(ai.getByTestId("ai-reply-s9")).toContainText("هل يناسبكم الأحد القادم؟");

  await ai.getByTestId("analyze-now").click();
  await expect(ai.getByTestId("ai-triage")).toContainText("الاهتمام 78/100");
  await expect(ai.getByTestId("ai-triage")).toContainText("يريد عرضاً توضيحياً");
  await expect.poll(() => lastCall(api, "POST", "/api/ai/triage")?.body).toEqual({ conversation_id: "78" });

  await ai.getByTestId("ai-summary").getByRole("button", { name: "تلخيص" }).click();
  await expect(ai.getByTestId("ai-summary")).toContainText("أبدى اهتمامه");
  await expect(ai.getByTestId("ai-summary")).toContainText("ما عدد الوحدات في المشروع؟");

  const ask = ai.getByTestId("ai-ask");
  await ask.getByLabel("اسأل الذاكرة").fill("هل تدعم المنصة تطبيق الجوال؟");
  await ask.getByRole("button", { name: "اسأل" }).click();
  await expect(ask.getByTestId("ask-answer")).toContainText("تطبيق جوال للمهندسين");
  await expect(ask.getByTestId("ask-answer")).toContainText("تكامل مع أنظمة المحاسبة");
  await expect.poll(() => lastCall(api, "POST", "/api/ai/objection")?.body).toMatchObject({ question: "هل تدعم المنصة تطبيق الجوال؟", conversation_id: "78" });
  await ask.getByRole("button", { name: "استخدام في الرد" }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue(/تطبيق جوال/);

  // AI down: the card says so with retry.
  wa.ai = "unavailable";
  await ai.getByTestId("analyze-now").click();
  await expect(ai).toContainText("الذكاء الاصطناعي غير متاح الآن");
});

test("unknown number: lane filter, attach to a company with a new contact", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox");
  await page.getByTestId("unknown-lane").click();
  await expect(page).toHaveURL(/unknown=1/);
  const list = page.getByTestId("conversation-list");
  await expect(list.getByTestId("conv-79")).toBeVisible();
  await expect(list.getByTestId("conv-77")).toBeHidden();
  await expect.poll(() => api.callsTo("GET", "/api/conversations/unknown").length).toBeGreaterThan(0);

  await list.getByTestId("conv-79").click();
  const card = page.getByTestId("unknown-card");
  await expect(card).toContainText("+966551234567");
  await card.getByRole("button", { name: "ربط بشركة" }).click();
  const dialog = page.getByTestId("attach-dialog");
  await dialog.getByTestId("attach-company").click();
  await page.getByRole("combobox", { name: "الشركة" }).last().fill("ريحان");
  await page.getByRole("option", { name: /شركة ريحان العقارية/ }).click();
  await expect(dialog.getByLabel("اسم جهة الاتصال الجديدة")).toHaveValue("م. خالد");
  await dialog.getByLabel("اسم جهة الاتصال الجديدة").fill("خالد الشمري");
  await dialog.getByRole("button", { name: "ربط" }).click();
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/79/attach")?.body).toEqual({
    company_id: "42",
    contact_id: null,
    contact_name: "خالد الشمري",
  });
  await expect(page.getByTestId("thread-title")).toHaveText("شركة ريحان العقارية");
  await expect.poll(() => wa.conversations.find((c) => c.id === "79")?.is_unknown).toBe(false);
});

test("quick replies insert a rendered template; keyboard J/K/Enter/R; live inbound reorders the list", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox");
  await expect(page.getByTestId("conv-77")).toBeVisible();
  await page.keyboard.press("KeyJ");
  await page.keyboard.press("KeyJ");
  await expect(page.getByTestId("conv-79")).toHaveAttribute("data-cursor", "true");
  await page.keyboard.press("KeyK");
  await expect(page.getByTestId("conv-77")).toHaveAttribute("data-cursor", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/inbox\/77$/);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("KeyR");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.keyboard.press("Escape");

  await page.getByTestId("quick-replies").click();
  await page.getByRole("option", { name: /رد سريع: إرسال العرض/ }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue("أهلاً محمد، أرسلت لكم الآن عرض شركة ريحان العقارية المختصر.");
  await expect.poll(() => lastCall(api, "POST", "/api/templates/t2/preview")?.body).toEqual({ company_id: "42", contact_id: "9" });

  // A reply arrives on conversation 78: it moves to the top and is announced.
  wa.messages.push(message("m99", "78", { direction: "inbound", body: "نعم أرسلوا العرض", status: "read", occurred_at: new Date().toISOString() }));
  const c78 = wa.conversations.find((c) => c.id === "78");
  Object.assign(c78 ?? {}, { last_activity_at: new Date().toISOString(), unread_count: 1, state: "replied" });
  await api.sendLive("inbox.message", { conversation_id: "78", message_id: "m99", direction: "inbound", state: "replied", unread_count: 1 });
  await expect(page.getByTestId("conversation-list").locator("li").first()).toContainText("شركة باحة المشاريع");
  await expect(page.getByTestId("conv-78")).toContainText("نعم أرسلوا العرض");

  // A receipt updates the tick of a message in the open thread.
  await api.sendLive("inbox.status", { conversation_id: "77", message_id: "m2", status: "read" });
  await expect(page.getByTestId("msg-m2").locator("[data-tick=read]")).toBeVisible();
});

test("switching conversations replaces the thread and the details panel (never stacks them)", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox");
  const list = page.getByTestId("conversation-list");
  for (const [id, title] of [
    ["77", "شركة ريحان العقارية"],
    ["78", "شركة باحة المشاريع"],
    ["77", "شركة ريحان العقارية"],
    ["80", "شركة سنام العقارية"],
    ["78", "شركة باحة المشاريع"],
  ] as const) {
    await list.getByTestId(`conv-${id}`).click();
    await expect(page).toHaveURL(new RegExp(`/inbox/${id}$`));
    await expect(page.getByTestId("thread")).toHaveCount(1);
    await expect(page.getByTestId("thread-title")).toHaveText(title);
    await expect(page.getByTestId("composer-input")).toHaveCount(1);
    await expect(page.getByTestId("side-panel")).toHaveCount(1);
  }
  // the keyboard path too
  await page.keyboard.press("KeyK");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("thread")).toHaveCount(1);
  await expect(page.getByTestId("side-panel")).toHaveCount(1);
});

for (const [viewport, folded, expected] of [
  [1366, false, "three"],
  [1280, false, "two"],
  [1280, true, "three"],
  [1024, false, "two"],
  [700, false, "one"],
] as const) {
  test(`inbox layout follows the room the page has: ${viewport} px, sidebar ${folded ? "folded" : "open"} → ${expected} pane(s)`, async ({ page, api }) => {
    loggedIn(api);
    await page.setViewportSize({ width: viewport, height: 900 });
    if (folded) await page.addInitScript(() => window.localStorage.setItem("salesai.sidebar", "collapsed"));
    await gotoReady(page, "/inbox/77");
    const thread = page.getByTestId("thread");
    await expect(thread.getByTestId("thread-title")).toHaveText("شركة ريحان العقارية");
    const width = async (id: string) => (await page.getByTestId(id).boundingBox())?.width ?? 0;
    if (expected === "one") {
      await expect(page.getByTestId("conversation-list")).toBeHidden();
      await expect(page.getByRole("button", { name: "العودة إلى القائمة" })).toBeVisible();
    } else {
      await expect(page.getByTestId("conversation-list")).toBeVisible();
      expect(await width("thread")).toBeGreaterThanOrEqual(400);
    }
    if (expected === "three") {
      await expect(page.getByTestId("side-panel")).toBeVisible();
      await expect(page.getByRole("button", { name: "تفاصيل المحادثة" })).toHaveCount(0);
      expect(await width("thread")).toBeGreaterThanOrEqual(420);
    } else {
      // the details go to a drawer instead of squeezing the thread
      await expect(page.getByTestId("side-panel")).toHaveCount(0);
      await page.getByRole("button", { name: "تفاصيل المحادثة" }).click();
      await expect(page.getByTestId("details-drawer").getByTestId("company-card")).toContainText("شركة ريحان العقارية");
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test("narrow screens: one pane at a time, back button and details drawer", async ({ page, api }) => {
  loggedIn(api);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/inbox");
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await expect(page.getByTestId("thread")).toBeHidden();
  await page.getByTestId("conv-77").click();
  await expect(page.getByTestId("thread")).toBeVisible();
  await expect(page.getByTestId("conversation-list")).toBeHidden();
  await page.getByRole("button", { name: "تفاصيل المحادثة" }).click();
  await expect(page.getByTestId("details-drawer").getByTestId("company-card")).toContainText("شركة ريحان العقارية");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "العودة إلى القائمة" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("thread paging: older messages via the before cursor and the «↓ الأحدث» pill", async ({ page, api, wa }) => {
  loggedIn(api);
  const base = Date.now() - 3 * 60 * 60_000;
  for (let i = 0; i < 45; i++) {
    wa.messages.push(
      message(`p${i}`, "78", {
        direction: i % 2 ? "inbound" : "outbound",
        body: `رسالة رقم ${i}`,
        status: "read",
        occurred_at: new Date(base + i * 60_000).toISOString(),
      }),
    );
  }
  await gotoReady(page, "/inbox/78");
  const thread = page.getByTestId("thread");
  await expect(thread.getByTestId("msg-p44")).toBeVisible();
  await expect(thread.getByTestId("msg-p0")).toHaveCount(0);
  await thread.getByTestId("load-older").click();
  await expect(thread.getByTestId("msg-p0")).toHaveCount(1);
  await expect.poll(() => api.callsTo("GET", "/api/conversations/78").map((c) => c.search.get("before"))).toContain("p5");
  await expect(thread.getByTestId("load-older")).toBeHidden();

  // Scrolled up, a new message arrives: the pill appears and brings the reader down. Scroll events are dispatched
  // asynchronously and the thread decides "at the bottom or not" in its scroll handler, so wait for that event
  // (React's listener on the element runs before this one) before the live message arrives.
  await thread.getByTestId("thread-scroll").evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        if (el.scrollTop === 0) return resolve();
        el.addEventListener("scroll", () => resolve(), { once: true });
        el.scrollTop = 0;
      }),
  );
  wa.messages.push(message("p99", "78", { direction: "inbound", body: "وصلت رسالة جديدة", status: "read", occurred_at: new Date().toISOString() }));
  await api.sendLive("inbox.message", { conversation_id: "78", message_id: "p99", direction: "inbound" });
  await expect(page.getByTestId("newest-pill")).toBeVisible();
  await page.getByTestId("newest-pill").click();
  await expect(page.getByTestId("newest-pill")).toBeHidden();
  await expect(thread.getByTestId("msg-p99")).toBeInViewport();
});

test("AI panel shows the newest triage only (the API lists suggestions newest first)", async ({ page, api, wa }) => {
  loggedIn(api);
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const ref = { conversation_id: "78", company_id: "43", contact_id: "10" };
  wa.suggestions = [
    // newest first, like GET /api/ai/suggestions
    suggestion("n2", "reply", { label: "جديد 2", text: "رد جديد ثانٍ", flags: [] }, { ...ref, job_id: "jNew", created_at: at(1) }),
    suggestion("n1", "reply", { label: "جديد 1", text: "رد جديد أول", flags: [] }, { ...ref, job_id: "jNew", created_at: at(1.01) }),
    suggestion("nu", "update", { intent: "redirect_to", summary: "أحالنا إلى م. خالد", lifecycle_stage: "opportunity" }, { ...ref, job_id: "jNew", created_at: at(1) }),
    suggestion("o1", "reply", { label: "قديم", text: "رد قديم", flags: [] }, { ...ref, job_id: "jOld", created_at: at(30) }),
    suggestion("ou", "update", { intent: "interested", summary: "ملخص قديم", lifecycle_stage: "qualified" }, { ...ref, job_id: "jOld", created_at: at(30) }),
  ];
  const conv = wa.conversations.find((c) => c.id === "78");
  if (conv) conv.intent = "redirect_to";
  await gotoReady(page, "/inbox/78");
  const ai = page.getByTestId("ai-panel");
  await expect(ai.locator("[data-testid^=ai-reply-]")).toHaveCount(2);
  await expect(ai.locator("[data-testid^=ai-reply-]").first()).toContainText("رد جديد أول");
  await expect(ai.getByTestId("ai-reply-o1")).toHaveCount(0);
  await expect(ai.getByTestId("ai-update-nu")).toBeVisible();
  await expect(ai.getByTestId("ai-update-ou")).toHaveCount(0);
  await expect(ai.getByTestId("ai-triage")).toContainText("أحالنا إلى شخص آخر");
  await expect(ai.getByTestId("ai-triage")).toContainText("أحالنا إلى م. خالد");
});
