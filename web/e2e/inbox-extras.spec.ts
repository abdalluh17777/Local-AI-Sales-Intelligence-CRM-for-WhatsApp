// Inbox: suspected opt-out — red «يحتاج انتباه» badge, filter chip, amber hold banner with the
// confirm / release decisions, live badge from inbox.message; manual send pending state (the API waits ~20 s: the
// mock holds the answer until the test releases it);
// the dispatcher's queued placeholder; voice messages with a transcript; phones as LTR islands.

import { message } from "./wa-mock/state";
import { gate, isoAt, type Rec } from "./wa-mock/core";
import { expect, gotoReady, lastCall, loggedIn, reloadReady, testWa as test } from "./ext-fixtures";
import type { WaState } from "./wa-fixtures";

/** Conversation 78 (باحة المشاريع) gets a suspected opt-out: «ممكن إلغاء الاجتماع وتأجيله؟» with 2 held sends. */
function suspect(wa: WaState) {
  const conv = wa.conversations.find((c) => c.id === "78") as Rec;
  Object.assign(conv, {
    state: "replied",
    needs_attention: true,
    intent: "suspected_opt_out",
    unread_count: 1,
    last_inbound_at: isoAt(-5),
    last_activity_at: isoAt(-5),
    last_message: { id: "m21", body: "ممكن إلغاء الاجتماع وتأجيله؟", direction: "inbound", status: "read", occurred_at: isoAt(-5) },
  });
  if (!wa.messages.some((m) => m.id === "m21")) {
    wa.messages.push(message("m21", "78", { direction: "inbound", body: "ممكن إلغاء الاجتماع وتأجيله؟", status: "read", occurred_at: isoAt(-5) }));
  }
  wa.holds["78"] = { suspected_opt_out: true, keyword: "إلغاء", rule: "question", message_id: "m21", text: "ممكن إلغاء الاجتماع وتأجيله؟", held_sends: 2 };
}

test("suspected opt-out: red badge and filter chip in the list, amber banner, confirm with a reason", async ({ page, api, wa }) => {
  loggedIn(api);
  suspect(wa);
  await gotoReady(page, "/inbox");
  const row = page.getByTestId("conv-78");
  await expect(row.getByTestId("needs-attention")).toHaveText("يحتاج انتباه");
  await expect(page.getByTestId("conv-77").getByTestId("needs-attention")).toHaveCount(0);

  await page.getByTestId("filter-attention").click();
  await expect(page).toHaveURL(/intent=suspected_opt_out/);
  await expect.poll(() => lastCall(api, "GET", "/api/conversations")?.search.get("intent")).toBe("suspected_opt_out");
  await expect(page.getByTestId("conversation-list").getByRole("link")).toHaveCount(1);

  await row.click();
  const banner = page.getByTestId("hold-banner");
  await expect(banner).toContainText("طلب إلغاء محتمل");
  await expect(banner.getByTestId("hold-keyword")).toHaveText("الكلمة: «إلغاء»");
  await expect(banner.getByTestId("hold-sends")).toHaveText("الإرسالات المعلقة: 2");
  await expect(banner).toContainText("ممكن إلغاء الاجتماع وتأجيله؟");

  await banner.getByTestId("hold-optout").click();
  const dialog = page.getByRole("dialog", { name: "تأكيد إلغاء الاشتراك" });
  await expect(dialog).toContainText("قائمة المنع");
  await dialog.getByLabel("السبب (اختياري)").fill("طلب صريح عبر الهاتف");
  await dialog.getByTestId("optout-confirm").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/78/opt-out")?.body).toEqual({ confirm: true, reason: "طلب صريح عبر الهاتف" });
  await expect(page.getByText("أُلغي اشتراك العميل وأُضيف رقمه إلى قائمة المنع")).toBeVisible();
  await expect(page.getByTestId("hold-banner")).toHaveCount(0);
  await expect(page.getByTestId("opted-out-notice")).toBeVisible();
});

test("release hold: «ليس إلغاءً — متابعة» resumes the held sends; the badge goes away", async ({ page, api, wa }) => {
  loggedIn(api);
  suspect(wa);
  await gotoReady(page, "/inbox/78");
  const banner = page.getByTestId("hold-banner");
  await banner.getByTestId("hold-release").click();
  const dialog = page.getByTestId("release-dialog");
  await expect(dialog.getByRole("heading", { name: "ليس طلب إلغاء — متابعة المحادثة" })).toBeVisible();
  await expect(dialog.getByTestId("release-cancel")).toBeChecked(); // the safe default: treat it as a normal reply
  await dialog.getByTestId("release-resume").check();
  await dialog.getByTestId("release-confirm").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/78/release-hold")?.body).toEqual({ resume: true });
  await expect(page.getByText("أُزيل التنبيه واستُؤنفت الإرسالات المعلقة (2)")).toBeVisible();
  await expect(page.getByTestId("hold-banner")).toHaveCount(0);
  await expect(page.getByTestId("conv-78").getByTestId("needs-attention")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeEnabled();
});

test("release hold with the default cancels the held sends; a hold already decided elsewhere answers no_hold quietly", async ({ page, api, wa }) => {
  loggedIn(api);
  suspect(wa);
  await gotoReady(page, "/inbox/78");
  await page.getByTestId("hold-release").click();
  await page.getByTestId("release-confirm").click();
  await expect.poll(() => lastCall(api, "POST", "/api/conversations/78/release-hold")?.body).toEqual({ resume: false });
  await expect(page.getByText("أُزيل التنبيه وأُلغيت الإرسالات المعلقة (2)")).toBeVisible();

  // Another operator decided meanwhile: the banner is stale, the API answers 409 no_hold.
  suspect(wa);
  await reloadReady(page);
  await expect(page.getByTestId("hold-banner")).toBeVisible();
  delete wa.holds["78"];
  await page.getByTestId("hold-release").click();
  await page.getByTestId("release-confirm").click();
  await expect(page.getByText("لم يعد هناك طلب معلّق في هذه المحادثة")).toBeVisible();
  await expect(page.getByTestId("release-dialog")).toHaveCount(0);
});

test("live inbox.message with suspected_opt_out shows the red badge at once and announces it", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/inbox");
  await expect(page.getByTestId("conv-78")).toBeVisible();
  await expect(page.getByTestId("conv-78").getByTestId("needs-attention")).toHaveCount(0);
  suspect(wa);
  await api.sendLive("inbox.message", {
    conversation_id: "78",
    message_id: "m21",
    direction: "inbound",
    state: "replied",
    unread_count: 1,
    opted_out: false,
    suspected_opt_out: true,
    needs_attention: true,
  });
  await expect(page.getByTestId("conv-78").getByTestId("needs-attention")).toBeVisible();
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: "طلب إلغاء محتمل من" })).toHaveCount(1);
});

test("manual send: a pending bubble with a spinning tick while the API waits; the kill-switch warning is shown", async ({ page, api, wa }) => {
  loggedIn(api);
  const sending = gate(); // the API's ~20 s gap: POST /messages answers when the test releases it
  wa.sendGate = sending;
  wa.sendWarnings = ["مفتاح الإيقاف الطارئ مفعّل: الحملات متوقفة، والرد اليدوي أُرسل"];
  await gotoReady(page, "/inbox/77");
  const input = page.getByTestId("composer-input");
  await input.fill("شكراً م. محمد، أرسلت لك العرض الآن");
  await input.press("Control+Enter");

  const pending = page.locator('[data-sending="true"]');
  await expect(pending).toContainText("شكراً م. محمد، أرسلت لك العرض الآن");
  await expect(pending.getByTestId("sending-label")).toHaveText("جارٍ الإرسال…");
  await expect(pending.locator('[data-tick="sending"]')).toBeVisible();
  await expect(page.getByTestId("composer-pending")).toContainText("قد يستغرق حتى 20 ثانية");
  await expect(input).toHaveValue(""); // the box is free for the next message

  sending.release();
  await expect(page.getByTestId("composer-pending")).toHaveCount(0);
  await expect(page.locator('[data-sending="true"]')).toHaveCount(0);
  const sent = page.getByTestId("thread").locator('[data-direction="out"]').filter({ hasText: "أرسلت لك العرض الآن" });
  await expect(sent.locator('[data-tick="sent"]')).toBeVisible();
  await expect(page.getByText("مفتاح الإيقاف الطارئ مفعّل")).toBeVisible();
});

test("the dispatcher's queued placeholder renders «جارٍ الإرسال…» with a spinner; an unknown delivery keeps its clock", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.messages.push(
    message("m90", "78", { body: "السلام عليكم أستاذة سارة (متابعة)", status: "queued", wa_message_id: null, campaign_id: "c1", occurred_at: isoAt(-1), raw_json: { placeholder: true } }),
  );
  wa.messages.push(message("m91", "78", { body: "رسالة لم يُعرف مصيرها", status: "queued", wa_message_id: null, unknown_delivery: true, occurred_at: isoAt(-0.5) }));
  await gotoReady(page, "/inbox/78");
  const placeholder = page.getByTestId("msg-m90");
  await expect(placeholder).toHaveAttribute("data-sending", "true");
  await expect(placeholder.getByTestId("sending-label")).toHaveText("جارٍ الإرسال…");
  await expect(placeholder.locator('[data-tick="sending"]')).toBeVisible();
  const unknown = page.getByTestId("msg-m91");
  await expect(unknown.locator('[data-tick="queued"]')).toBeVisible();
  await expect(unknown).toContainText("حالة التسليم غير مؤكدة");
});

test("voice message: audio player from media_url and a collapsible transcript with copy", async ({ page, api, wa, context }) => {
  loggedIn(api);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  wa.messages.push(
    message("m95", "77", {
      direction: "inbound",
      body: null,
      media_kind: "audio",
      media_mime: "audio/ogg",
      media_path: "E:\\gateway\\media\\m95.ogg",
      media_url: "/api/messages/m95/media",
      raw_json: { transcript: "أهلاً، نبي نحدد موعد العرض يوم الأحد الساعة عشرة." },
      status: "read",
      occurred_at: isoAt(-1),
    }),
  );
  await page.route("**/api/messages/m95/media", (route) => route.fulfill({ status: 200, contentType: "audio/ogg", body: "" }));
  await gotoReady(page, "/inbox/77");
  const bubble = page.getByTestId("msg-m95");
  await expect(bubble.getByTestId("audio-player")).toHaveAttribute("src", "/api/messages/m95/media");
  const transcript = bubble.getByTestId("transcript");
  await expect(transcript).not.toContainText("نحدد موعد العرض");
  await transcript.getByRole("button", { name: "إظهار النص" }).click();
  await expect(transcript).toContainText("أهلاً، نبي نحدد موعد العرض يوم الأحد الساعة عشرة.");
  await transcript.getByRole("button", { name: /^نسخ/ }).click();
  await expect(page.getByText("نُسخ النص")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("أهلاً، نبي نحدد موعد العرض يوم الأحد الساعة عشرة.");
});

test("RTL phones: an unknown number's title, list row and live toast keep the phone in an LTR island", async ({ page, api, wa }) => {
  loggedIn(api);
  const unknown = wa.conversations.find((c) => c.id === "79") as Rec;
  Object.assign(unknown, { push_name: null, ai_summary: null });
  await gotoReady(page, "/inbox/79");
  const title = page.getByTestId("thread-title");
  await expect(title.locator('bdi[dir="ltr"]')).toHaveText("+966551234567");
  const row = page.getByTestId("conv-79");
  await expect(row.locator('bdi[dir="ltr"]').first()).toHaveText("+966551234567");
  // Visual snapshot of the RTL row with the phone island (the relative time is masked: it changes every run).
  await expect(row).toHaveScreenshot("unknown-phone-row.png", { mask: [row.locator("time")], maxDiffPixelRatio: 0.02 });

  await api.sendLive("notification", {
    id: "n-live-1",
    kind: "inbox.reply",
    title: "رد جديد من +966551234567",
    body: "966551234567@s.whatsapp.net: هل تدعمون التطبيق؟",
    link: "/inbox/79",
    read_at: null,
    created_at: new Date().toISOString(),
  });
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "رد جديد من" });
  await expect(toast.locator('bdi[dir="ltr"]').first()).toHaveText("+966551234567");
  await expect(toast.locator('bdi[dir="ltr"]').nth(1)).toHaveText("966551234567@s.whatsapp.net");
});

