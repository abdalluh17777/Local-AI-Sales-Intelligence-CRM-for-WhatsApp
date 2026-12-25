// Settings: explicit opt-out phrases (automatic vs suspected), backup mirror_include_auth with its warning,
// الإعدادات › البريد (masked password, test message), › الواجهة البرمجية (tokens shown once, revoke; webhooks
// add/edit/test/delete; intake documentation).

import { expect, gotoReady, lastCall, loggedIn, testBase, testCrm } from "./ext-fixtures";

testBase("sending: explicit opt-out phrases sit next to the keywords with the automatic/suspected explanation", async ({ page, api }) => {
  loggedIn(api);
  api.state.settings.opt_out_phrases = ["أوقفوا الرسائل", "إزالة من القائمة"];
  await gotoReady(page, "/settings/sending");
  const rules = page.getByTestId("optout-rules");
  await expect(rules).toContainText("تلقائي");
  await expect(rules).toContainText("محتمل");
  await expect(rules).toContainText("ممكن إلغاء الاجتماع؟");

  const card = page.getByTestId("settings-optout-phrases");
  await expect(card.getByText("أوقفوا الرسائل", { exact: true })).toBeVisible();
  const input = card.getByLabel("عبارة جديدة");
  await input.fill("لا أرغب بالتواصل، شكراً");
  await input.press("Enter");
  await expect(card.getByText("لا أرغب بالتواصل، شكراً", { exact: true })).toBeVisible(); // a comma does not split a phrase
  await card.getByRole("button", { name: "حذف إزالة من القائمة" }).click();
  await card.getByRole("button", { name: "حفظ" }).click();
  await expect(card.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => lastCall(api, "PUT", "/api/settings/opt_out_phrases")?.body).toEqual({ value: ["أوقفوا الرسائل", "لا أرغب بالتواصل، شكراً"] });
});

testCrm("backup: including the WhatsApp session in the mirror shows a warning and saves mirror_include_auth", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/backup");
  const card = page.getByTestId("settings-backup");
  const includeAuth = card.getByRole("switch", { name: "تضمين جلسة واتساب في النسخة الإضافية" });
  await expect(includeAuth).not.toBeChecked(); // the stored setting is loaded (off): no warning yet
  await expect(card.getByTestId("include-auth-warning")).toHaveCount(0);
  await includeAuth.click();
  await expect(card.getByTestId("include-auth-warning")).toContainText("يستطيع استخدام رقم واتساب");
  await card.getByRole("button", { name: "حفظ" }).click();
  await expect(card.getByText("تم الحفظ")).toBeVisible();
  await expect.poll(() => (lastCall(api, "PUT", "/api/settings/backup")?.body as { value: Record<string, unknown> } | undefined)?.value.mirror_include_auth).toBe(true);
});

testBase("e-mail settings: the password stays masked and is kept unless changed; a test message goes to the admin", async ({ page, api, ext }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/email");
  const card = page.getByTestId("settings-email");
  await expect(card.getByTestId("email-configured")).toHaveText("البريد مُعدّ");
  await expect(card.getByLabel("خادم SMTP")).toHaveValue("smtp.example.com");
  await expect(card.getByLabel("بريد المرسل")).toHaveValue("sales@memar.example");
  await expect(card.getByRole("switch", { name: "اتصال مشفّر (TLS)" })).toBeChecked();
  const password = card.getByTestId("email-password");
  await expect(password).toHaveValue("");
  await expect(password).toHaveAttribute("placeholder", "••••••••");
  await expect(card.getByText("محفوظة — اتركها فارغة لعدم تغييرها")).toBeVisible();

  await card.getByLabel("اسم المرسل").fill("عبدالله — معمار");
  await card.getByRole("button", { name: "حفظ" }).click();
  await expect(page.getByText("حُفظت إعدادات البريد")).toBeVisible();
  await expect.poll(() => lastCall(api, "PUT", "/api/email/settings")?.body).toEqual({
    host: "smtp.example.com",
    port: 587,
    username: "sales@memar.example",
    password: null, // null = keep the stored password
    from_name: "عبدالله — معمار",
    from_email: "sales@memar.example",
    use_tls: true,
  });
  await expect.poll(() => ext.emailSettings?.has_password).toBe(true);

  const test = page.getByTestId("email-test");
  await expect(test).toContainText(api.state.user.email);
  await test.getByTestId("email-test-send").click();
  await expect(page.getByText(`أُرسلت رسالة الاختبار إلى ${api.state.user.email}`)).toBeVisible();
  await expect.poll(() => api.callsTo("POST", "/api/email/test")).toHaveLength(1);
});

testBase("API tokens: create one, it is shown once with a copy button, then revoke it", async ({ page, api, context }) => {
  loggedIn(api);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await gotoReady(page, "/settings/api");
  const card = page.getByTestId("tokens-card");
  await expect(card.getByTestId("token-row")).toHaveCount(1);
  await expect(card.getByTestId("token-row").first()).toContainText("نموذج الموقع");
  await expect(card.getByTestId("token-row").first()).toContainText("sai_7f3a…");

  await card.getByTestId("token-new").click();
  const create = page.getByTestId("token-create");
  await create.getByTestId("token-create-submit").click();
  await expect(create.getByText("اكتب اسماً يذكّرك بمكان استخدام الرمز")).toBeVisible();
  await create.getByTestId("token-name").fill("أداة الأتمتة");
  await create.getByTestId("token-create-submit").click();

  const shown = page.getByTestId("token-shown");
  await expect(shown.getByRole("heading", { name: "انسخ الرمز الآن" })).toBeVisible();
  const value = (await shown.getByTestId("token-shown-value").textContent()) ?? "";
  expect(value).toMatch(/^sai_[a-z0-9]{10,}$/);
  await shown.getByTestId("token-shown-copy").click();
  await expect(shown.getByTestId("token-shown-copy")).toHaveAttribute("data-copied", "true");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);
  await expect.poll(() => (lastCall(api, "POST", "/api/tokens")?.body as Record<string, unknown> | undefined)?.name).toBe("أداة الأتمتة");
  await shown.getByTestId("token-shown-done").click();
  await expect(shown).toBeHidden();
  await expect(page.getByText(value)).toHaveCount(0); // never shown again

  const created = lastCall(api, "POST", "/api/tokens")?.body as Record<string, unknown>;
  expect(created.scopes).toEqual(["intake"]); //: the website intake scope is the default
  expect(created.expires_at).toBeNull();

  const row = card.getByTestId("token-row").filter({ hasText: "أداة الأتمتة" });
  await expect(row).toContainText("بواسطة عبدالله");
  await row.getByRole("button", { name: "إلغاء الرمز: أداة الأتمتة" }).click();
  const confirm = page.getByRole("dialog", { name: "إلغاء الرمز «أداة الأتمتة»؟" });
  await confirm.getByRole("button", { name: "إلغاء الرمز" }).click();
  await expect(confirm).toBeHidden();
  await expect(row).toHaveCount(0); // DELETE removes it: it stops working at once
  await expect(page.getByText("أُلغي الرمز")).toBeVisible();
  await expect.poll(() => api.callsTo("DELETE", /^\/api\/tokens\/tok\d+$/)).toHaveLength(1);
});

testBase("webhooks: add (the generated secret is shown once), edit with secret rotation, test and delete; intake docs", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/api");
  const card = page.getByTestId("webhooks-card");
  await expect(card.getByTestId("webhook-row")).toHaveCount(1);
  await expect(card.getByTestId("webhook-row").first()).toContainText("رد جديد في صندوق الوارد"); // label_ar from the API

  await card.getByTestId("webhook-new").click();
  let dialog = page.getByTestId("webhook-dialog");
  await dialog.getByTestId("webhook-url").fill("ftp://bad");
  await dialog.getByTestId("webhook-save").click();
  await expect(dialog.getByText("أدخل عنواناً يبدأ بـ https:// أو http://")).toBeVisible();
  await dialog.getByTestId("webhook-url").fill("https://n8n.example.com/webhook/crm");
  await dialog.getByTestId("webhook-event-deal.won").click();
  await dialog.getByTestId("webhook-save").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "POST", "/api/webhooks")?.body).toEqual({ url: "https://n8n.example.com/webhook/crm", events: ["inbox.reply", "deal.won"], is_active: true });
  let shown = page.getByTestId("webhook-secret-shown");
  await expect(shown.getByRole("heading", { name: "انسخ سر التوقيع الآن" })).toBeVisible();
  await expect(shown.getByTestId("webhook-secret-shown-value")).toHaveText(/^whsec[0-9a-f]+$/);
  await shown.getByTestId("webhook-secret-shown-done").click();
  await expect(shown).toBeHidden();

  const row = card.getByTestId("webhook-row").filter({ hasText: "n8n.example.com" });
  await expect(row).toContainText("صفقة مكسوبة");
  await expect(row).toContainText("لم يُرسل شيء بعد");
  await row.getByTestId("webhook-test").click();
  await expect(page.getByText("وصل الحدث التجريبي (200)")).toBeVisible();
  await expect(row).toContainText("200");

  await row.getByTestId("webhook-edit").click();
  dialog = page.getByTestId("webhook-dialog");
  await expect(dialog).toContainText("سر التوقيع يبدأ بـ");
  await dialog.getByRole("switch", { name: "مفعّل" }).click();
  await dialog.getByTestId("webhook-rotate").click();
  await dialog.getByTestId("webhook-save").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "PATCH", /^\/api\/webhooks\/wh\d+$/)?.body).toEqual({ url: "https://n8n.example.com/webhook/crm", events: ["inbox.reply", "deal.won"], is_active: false, rotate_secret: true });
  shown = page.getByTestId("webhook-secret-shown");
  await expect(shown.getByTestId("webhook-secret-shown-value")).toHaveText(/^whsec/);
  await shown.getByTestId("webhook-secret-shown-done").click();
  await expect(row).toContainText("متوقف");

  await row.getByTestId("webhook-delete").click();
  await page.getByRole("dialog", { name: "حذف هذا الـ Webhook؟" }).getByRole("button", { name: "حذف" }).click();
  await expect(card.getByTestId("webhook-row")).toHaveCount(1);

  const intake = page.getByTestId("intake-card");
  await expect(intake.getByTestId("intake-endpoint")).toContainText("/api/intake/lead");
  await expect(intake.getByTestId("intake-curl")).toContainText("Authorization: Bearer <token>");
});
