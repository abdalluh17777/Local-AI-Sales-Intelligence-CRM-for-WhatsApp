// CRM extras: «ملاحظة صوتية» (company timeline, task drawer) with POST /api/voice/memo, «بريد» (AI draft, send,
// mailto: fallback without SMTP), the company page «الذكاء الاصطناعي» suggestions, and the «المحادثات» tab chips.

import { expect, gotoReady, lastCall, loggedIn, testCrm as test } from "./ext-fixtures";

const AUDIO = { name: "memo.webm", mimeType: "audio/webm", buffer: Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYEC", "base64") };

test("voice memo from the company timeline: upload → transcript and call note → «تسجيل كنشاط» accepts the suggestion", async ({ page, api, ext }) => {
  loggedIn(api);
  await gotoReady(page, "/companies/c1#timeline");
  await page.getByTestId("voice-memo-button").click();
  const dialog = page.getByTestId("voice-dialog");
  await expect(dialog.getByRole("heading", { name: "ملاحظة صوتية" })).toBeVisible();
  await expect(dialog.getByTestId("voice-process")).toBeDisabled();
  await dialog.getByTestId("voice-file").setInputFiles(AUDIO);
  await expect(dialog.getByTestId("voice-ready")).toContainText("memo.webm");
  await dialog.getByTestId("voice-process").click();

  await expect(dialog.getByTestId("voice-transcript")).toHaveText("تكلمت مع المهندس سالم، مهتم بالمنصة ويبي عرض توضيحي يوم الأحد.");
  const note = dialog.getByTestId("voice-note");
  await expect(note.getByTestId("voice-outcome")).toHaveText("مهتم ويطلب عرضاً توضيحياً");
  await expect(note.getByTestId("voice-next")).toHaveText("إرسال موعد العرض يوم الأحد");
  await expect(note.locator('bdi[dir="ltr"]')).toHaveText("+966505551234");
  await expect.poll(() => String(lastCall(api, "POST", "/api/voice/memo")?.body)).toContain('name="file"; filename="memo.webm"');
  const upload = lastCall(api, "POST", "/api/voice/memo");
  expect(String(upload?.body)).toMatch(/name="company_id"\r?\n\r?\nc1/);

  await note.getByTestId("voice-log").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("سُجّلت الملاحظة في الخط الزمني")).toBeVisible();
  const sid = ext.suggestions[0]?.id as string;
  await expect.poll(() => api.callsTo("POST", `/api/ai/suggestions/${sid}/accept`)).toHaveLength(1);
});

test("voice memo when whisper is not available: 503 voice_unavailable shows an Arabic notice; the task drawer offers it too", async ({ page, api, ext }) => {
  loggedIn(api);
  ext.voice = "unavailable";
  await gotoReady(page, "/tasks");
  await page.getByRole("table", { name: "قائمة المهام" }).getByRole("button", { name: "متابعة عرض باحة", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "تعديل المهمة" });
  await drawer.getByTestId("voice-memo-button").click();
  const dialog = page.getByTestId("voice-dialog");
  await dialog.getByTestId("voice-file").setInputFiles(AUDIO);
  await dialog.getByTestId("voice-process").click();
  const notice = dialog.getByTestId("voice-unavailable");
  await expect(notice).toContainText("تفريغ الصوت غير متاح الآن");
  await expect(notice).toContainText("النموذج غير محمّل على المعالج الرسومي");
  await expect.poll(() => String(lastCall(api, "POST", "/api/voice/memo")?.body)).toMatch(/name="company_id"\r?\n\r?\nc1/);
  // A file that is not audio is refused before upload.
  await dialog.getByTestId("voice-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(dialog.getByRole("alert")).toContainText("اختر ملفاً صوتياً");
});

test("e-mail from the company page: recipients from the contacts, AI draft, edit, send", async ({ page, api, ext }) => {
  loggedIn(api);
  await gotoReady(page, "/companies/c1");
  await page.getByTestId("email-button").click();
  const dialog = page.getByTestId("email-dialog");
  await expect(dialog.getByTestId("email-to")).toContainText("m.otaibi@baha.example");
  await dialog.getByTestId("email-send").click();
  await expect(dialog.getByText("اكتب موضوع الرسالة")).toBeVisible(); // nothing is sent before it is complete
  expect(api.callsTo("POST", "/api/email/send")).toHaveLength(0);

  await dialog.getByLabel("ملاحظات للمساعد (اختياري)").fill("ذكّره بالعرض التوضيحي");
  await dialog.getByTestId("email-draft").click();
  await expect(dialog.getByTestId("email-subject")).toHaveValue("متابعة: منصة معمار لإدارة التسليمات");
  await expect(dialog.getByTestId("email-body")).toHaveValue(/شكراً على وقتك اليوم/);
  await expect.poll(() => lastCall(api, "POST", "/api/email/draft")?.body).toEqual({ company_id: "c1", contact_id: "p1", purpose: "followup", instructions: "ذكّره بالعرض التوضيحي" });
  await dialog.getByTestId("email-subject").fill("متابعة العرض التوضيحي");
  await dialog.getByTestId("email-send").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("أُرسلت الرسالة وسُجلت في الخط الزمني")).toBeVisible();
  await expect.poll(() => ext.sent.length).toBe(1);
  const sent = ext.sent[0] as Record<string, unknown>;
  expect(sent).toMatchObject({ to_email: "m.otaibi@baha.example", subject: "متابعة العرض التوضيحي", company_id: "c1", contact_id: "p1", attachment_ids: [] });
  expect(String(sent.body_text)).toContain("شكراً على وقتك اليوم");
  expect(String(sent.suggestion_id)).toMatch(/^s\d+$/); // the AI draft's suggestion is recorded with the send
});

test("e-mail without SMTP: 503 email_not_configured offers the same message as a mailto: link", async ({ page, api, ext }) => {
  loggedIn(api);
  ext.emailConfigured = false;
  await gotoReady(page, "/companies/c1");
  await page.getByTestId("email-button").click();
  const dialog = page.getByTestId("email-dialog");
  await dialog.getByTestId("email-subject").fill("عرض توضيحي");
  await dialog.getByTestId("email-body").fill("مرحباً، نقترح موعداً يوم الأحد.");
  await dialog.getByTestId("email-send").click();
  const notice = dialog.getByTestId("email-not-configured");
  await expect(notice).toContainText("البريد غير مُعدّ بعد");
  const link = notice.getByTestId("mailto-link");
  await expect(link).toHaveAttribute("href", /^mailto:m\.otaibi@baha\.example\?subject=/);
  const href = (await link.getAttribute("href")) ?? "";
  expect(decodeURIComponent(href)).toContain("subject=عرض توضيحي");
  expect(decodeURIComponent(href)).toContain("body=مرحباً، نقترح موعداً يوم الأحد.");
  await expect(notice.getByRole("link", { name: "إعدادات البريد" })).toHaveAttribute("href", "/settings/email");
});

test("company «الذكاء الاصطناعي»: pending call notes and e-mail drafts with accept / reject", async ({ page, api, ext }) => {
  loggedIn(api);
  const base = { company_id: "c1", contact_id: "p1", conversation_id: null, job_id: "j1", decision: "pending", final_text: null, decided_at: null, decided_by: null };
  ext.suggestions.push(
    { ...base, id: "s-call", kind: "call_note", created_at: new Date(Date.now() - 60_000).toISOString(), payload: { interaction: { outcome: "طلب عرض سعر", next_action: "إرسال العرض غداً" } } },
    { ...base, id: "s-mail", kind: "email", created_at: new Date().toISOString(), payload: { subject: "عرض السعر المطلوب", body: "مرفق عرض السعر." } },
  );
  await gotoReady(page, "/companies/c1");
  const panel = page.getByTestId("company-ai");
  await expect(panel.getByTestId("company-ai-call_note")).toContainText("إرسال العرض غداً");
  await expect(panel.getByTestId("company-ai-email")).toContainText("عرض السعر المطلوب");

  await panel.getByTestId("company-ai-call_note").getByTestId("company-ai-accept").click();
  await expect(page.getByText("اُعتمد الاقتراح")).toBeVisible();
  await expect.poll(() => api.callsTo("POST", "/api/ai/suggestions/s-call/accept")).toHaveLength(1);
  await expect(panel.getByTestId("company-ai-call_note")).toHaveCount(0);

  await panel.getByTestId("company-ai-email").getByTestId("company-ai-reject").click();
  await expect.poll(() => api.callsTo("POST", "/api/ai/suggestions/s-mail/reject").length).toBe(1);
  await expect(panel).toContainText("لا توجد اقتراحات معلقة.");
});

test("company «المحادثات» tab: state and intent chips, the red needs-attention badge, deep links to the inbox", async ({ page, api, crm }) => {
  loggedIn(api);
  const now = new Date().toISOString();
  const conv = (id: string, extra: Record<string, unknown>) => ({
    id,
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
    push_name: null,
    unread_count: 0,
    needs_attention: false,
    intent: null,
    last_activity_at: now,
    last_inbound_at: now,
    last_outbound_at: now,
    awaiting_until: null,
    assigned_user_id: null,
    ai_summary: null,
    created_at: now,
    last_message: { id: `${id}-m`, body: "نص", direction: "inbound", status: "read", occurred_at: now },
    ...extra,
  });
  crm.conversations = [
    conv("v1", { needs_attention: true, intent: "suspected_opt_out", unread_count: 1, last_message: { id: "v1-m", body: "ممكن إلغاء الاجتماع؟", direction: "inbound", status: "read", occurred_at: now } }),
    conv("v2", { state: "engaged", intent: "interested", contact_name: null, push_name: null, phone: "+966559990000" }),
  ];
  await gotoReady(page, "/companies/c1#conversations");
  const rows = page.getByTestId("company-conversation");
  await expect(rows).toHaveCount(2);
  const first = rows.filter({ hasText: "ممكن إلغاء الاجتماع؟" });
  await expect(first).toHaveAttribute("data-attention", "true");
  await expect(first.getByTestId("needs-attention")).toBeVisible();
  await expect(first).toContainText("ردّ العميل");
  await expect(first.getByRole("link")).toHaveAttribute("href", "/inbox/v1");
  const second = rows.filter({ hasText: "+966559990000" });
  await expect(second).toContainText("قيد المتابعة");
  await expect(second.locator("[data-intent]")).toHaveAttribute("data-intent", "interested");
  await expect(second.locator('bdi[dir="ltr"]').first()).toHaveText("+966559990000");
});
