// The AI offer policy in the inbox, the template variants and the e-mail dialog,
// the «طلب من الموقع» card, the token scope UI and the local-webhook warning.

import { expect, gotoReady, lastCall, loggedIn, testBase, testCrm, testWa } from "./ext-fixtures";

type Rec = Record<string, unknown>;

testWa("inbox: a soft-flagged reply needs an edit before «استخدام»; a hard-flagged one is never usable", async ({ page, api, wa }) => {
  loggedIn(api);
  const byId = (id: string) => wa.suggestions.find((s) => s.id === id) as Rec;
  (byId("s2").payload as Rec).flags = ["too_long", "uncited"];
  (byId("s3").payload as Rec).flags = ["forbidden:قريبًا"]; // an older row: the API no longer stores such texts
  await gotoReady(page, "/inbox/77");
  const ai = page.getByTestId("ai-panel");

  // the clean reply works as before
  await expect(ai.getByTestId("ai-reply-s1").getByRole("button", { name: "استخدام", exact: true })).toBeEnabled();

  const soft = ai.getByTestId("ai-reply-s2");
  await expect(soft).toContainText("أطول من الحد المسموح");
  await expect(soft).toContainText("دون مصدر من الذاكرة");
  await expect(soft.getByTestId("ai-edit-first")).toBeVisible();
  await expect(soft.getByRole("button", { name: "استخدام", exact: true })).toBeDisabled();
  await soft.getByRole("button", { name: "تعديل" }).click();
  const useEdited = soft.getByRole("button", { name: "استخدام النص المعدّل" });
  await expect(useEdited).toBeDisabled(); // unchanged text
  await soft.getByRole("textbox").fill("هل يناسبكم اتصال قصير غداً؟");
  await expect(useEdited).toBeEnabled();
  await expect(soft.getByTestId("ai-edit-first")).toBeHidden();
  await useEdited.click();
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveValue("هل يناسبكم اتصال قصير غداً؟");
  await page.getByTestId("send").click();
  await expect.poll(() => lastCall(api, "POST", "/api/ai/suggestions/s2/accept")?.body).toEqual({ final_text: "هل يناسبكم اتصال قصير غداً؟" });

  const hard = ai.getByTestId("ai-reply-s3");
  await expect(hard).toContainText("عبارة ممنوعة: قريبًا");
  await expect(hard.getByTestId("ai-blocked")).toBeVisible();
  await expect(hard.getByRole("button", { name: "استخدام", exact: true })).toBeDisabled();
  await expect(hard.getByRole("button", { name: "تعديل" })).toHaveCount(0);
});

testWa("template variants: a hard-flagged variant is held back, a soft-flagged one is used only once edited", async ({ page, api }) => {
  loggedIn(api);
  await page.route("**/api/ai/template-variants", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        job: { id: "jv", kind: "template_variants", latency_ms: 900 },
        output: {
          variants: [
            { label: "A", body: "نص نظيف للقالب", note: "", lost_placeholders: [], flags: [] },
            { label: "B", body: "نص طويل جداً للقالب", note: "", lost_placeholders: [], flags: ["too_long"] },
            { label: "C", body: "نص فقد متغيره", note: "", lost_placeholders: ["{{ contact.first_name }}"], flags: ["placeholders_lost"] },
          ],
          flags: ["too_long", "placeholders_lost"],
          rejected_by_policy: [{ index: 2, label: "C", flags: ["placeholders_lost"] }],
        },
        flags: ["too_long", "placeholders_lost"],
        suggestions: [],
      }),
    }),
  );
  await gotoReady(page, "/templates/t3");
  await page.getByRole("button", { name: "توليد نسخ بديلة" }).click();
  const cards = page.getByTestId("ai-variant");
  await expect(cards).toHaveCount(2); // C never shows
  await expect(page.getByTestId("ai-variants-held")).toContainText("حُجب نص مقترح واحد");
  const b = cards.nth(1);
  await expect(b).toContainText("أطول من الحد المسموح");
  await expect(b.getByRole("button", { name: "استخدام كنص أساسي" })).toBeDisabled();
  await expect(b.getByRole("button", { name: "إضافة كنسخة" })).toBeDisabled();
  await b.getByRole("button", { name: "تعديل" }).click();
  await b.getByRole("textbox").fill("نص أقصر للقالب");
  await b.getByRole("button", { name: "استخدام كنص أساسي" }).click();
  await expect(page.getByTestId("template-body")).toHaveValue("نص أقصر للقالب");
});

testCrm("e-mail: a held draft is not filled; a soft-flagged draft is sent only once edited", async ({ page, api, ext }) => {
  loggedIn(api);
  let flags: string[] = ["forbidden:سارع"];
  await page.route("**/api/email/draft", (route) => {
    const output = { subject: "منصة معمار", body_text: "السلام عليكم، سارع بالاشتراك.", body_markdown: "", cited_fact: "", flags };
    const offered = !flags.some((f) => f.startsWith("forbidden:"));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        job: { id: "je", kind: "email_draft", latency_ms: 800 },
        output,
        flags,
        suggestions: offered ? [{ id: "s77", kind: "email", company_id: "c1", contact_id: "p1", decision: "pending", payload: output, created_at: new Date().toISOString() }] : [],
      }),
    });
  });
  await gotoReady(page, "/companies/c1");
  await page.getByTestId("email-button").click();
  const dialog = page.getByTestId("email-dialog");
  await dialog.getByTestId("email-draft").click();
  await expect(dialog.getByTestId("email-draft-held")).toContainText("حُجب هذا النص");
  await expect(dialog.getByTestId("email-body")).toHaveValue("");

  flags = ["not_arabic"];
  await dialog.getByTestId("email-draft").click();
  await expect(dialog.getByTestId("email-body")).toHaveValue("السلام عليكم، سارع بالاشتراك.");
  await expect(dialog.getByTestId("email-draft-flags")).toContainText("ليس بالعربية");
  await expect(dialog.getByTestId("email-send")).toBeDisabled();
  await dialog.getByTestId("email-body").fill("السلام عليكم، يسعدنا تعريفكم بالمنصة.");
  await expect(dialog.getByTestId("email-send")).toBeEnabled();
  await dialog.getByTestId("email-send").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => ext.sent[0]).toMatchObject({ suggestion_id: "s77", body_text: "السلام عليكم، يسعدنا تعريفكم بالمنصة." });
});

testCrm("«طلب من الموقع»: a website request on a matched company is merged or dismissed", async ({ page, api, crm }) => {
  loggedIn(api);
  const company = crm.companies.find((c) => c.id === "c1") as Rec;
  company.research_json = {
    ...(company.research_json as Rec | null),
    _intake_pending: [
      { id: "in1", at: new Date().toISOString(), company_name: "شركة مزيفة", contact_name: null, phone: "+966500000711", email: "attacker@example.com", note: null, matched_by: "phone", matched_contact_id: "p1", matched_contact_name: "م. محمد العتيبي" },
      { id: "in2", at: new Date().toISOString(), company_name: company.name, contact_name: "خالد", phone: "+966557770001", email: null, note: "نريد عرضاً", matched_by: "name", matched_contact_id: null, matched_contact_name: null },
    ],
  };
  await gotoReady(page, "/companies/c1");
  const card = page.getByTestId("intake-card");
  await expect(card.getByRole("heading", { name: /طلب من الموقع/ })).toBeVisible();
  const requests = card.getByTestId("intake-request");
  await expect(requests).toHaveCount(2);
  // newest first: «خالد» by company name
  await expect(requests.first()).toContainText("تطابق اسم الشركة مع سجل موجود");
  await expect(requests.first()).toContainText("نريد عرضاً");
  await expect(requests.nth(1)).toContainText("attacker@example.com");

  await requests.nth(1).getByTestId("intake-dismiss").click();
  await expect.poll(() => lastCall(api, "POST", "/api/companies/c1/intake/dismiss")?.body).toEqual({ entry_id: "in1" });
  await expect(requests).toHaveCount(1);

  await requests.first().getByTestId("intake-merge").click();
  const dialog = page.getByTestId("intake-merge-dialog");
  await expect(dialog.getByTestId("intake-merge-name")).toHaveValue("خالد");
  await dialog.getByTestId("intake-merge-confirm").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "POST", "/api/companies/c1/intake/merge")?.body).toEqual({ entry_id: "in2", full_name: "خالد" });
  await expect(page.getByText("أُضيفت وسيلة تواصل واحدة")).toBeVisible();
  await expect(card).toBeHidden();
  await expect.poll(() => crm.contacts.some((p) => p.full_name === "خالد" && p.company_id === "c1")).toBe(true);
});

testBase("API tokens: «استقبال طلبات الموقع» is the default; «قراءة وكتابة» shows a warning and needs a confirmation", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/api");
  const card = page.getByTestId("tokens-card");
  await expect(card.getByTestId("token-row").first().getByTestId("token-scope-cell")).toContainText("قراءة وكتابة"); // the seeded write token, as a warning chip

  await card.getByTestId("token-new").click();
  let create = page.getByTestId("token-create");
  await expect(create.getByTestId("token-scope")).toContainText("استقبال طلبات الموقع");
  await create.getByTestId("token-name").fill("نموذج الموقع الجديد");
  await create.getByTestId("token-create-submit").click();
  await page.getByTestId("token-shown").getByTestId("token-shown-done").click();
  await expect.poll(() => (lastCall(api, "POST", "/api/tokens")?.body as Rec | undefined)?.scopes).toEqual(["intake"]);
  await expect(card.getByTestId("token-row").filter({ hasText: "نموذج الموقع الجديد" })).toContainText("استقبال طلبات الموقع");

  await card.getByTestId("token-new").click();
  create = page.getByTestId("token-create");
  await create.getByTestId("token-name").fill("أداة الأتمتة");
  await create.getByTestId("token-scope").click();
  await page.getByRole("option", { name: "قراءة وكتابة" }).click();
  await expect(create.getByTestId("token-write-warning")).toContainText("يستطيع إنشاء السجلات وتعديلها");
  const before = api.callsTo("POST", "/api/tokens").length;
  await create.getByTestId("token-create-submit").click();
  await expect(create.getByTestId("token-confirm-required")).toBeVisible();
  expect(api.callsTo("POST", "/api/tokens")).toHaveLength(before); // nothing sent without the confirmation
  await create.getByTestId("token-confirm-write").click();
  await create.getByTestId("token-create-submit").click();
  await page.getByTestId("token-shown").getByTestId("token-shown-done").click();
  await expect.poll(() => lastCall(api, "POST", "/api/tokens")?.body).toMatchObject({ name: "أداة الأتمتة", scopes: ["write"], confirm_write: true });
});

testBase("webhooks: a local URL is accepted with a warning chip; a metadata address needs «السماح»", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/api");
  const card = page.getByTestId("webhooks-card");
  await card.getByTestId("webhook-new").click();
  let dialog = page.getByTestId("webhook-dialog");
  await dialog.getByTestId("webhook-url").fill("http://127.0.0.1:5678/webhook/crm");
  await expect(dialog.getByTestId("webhook-local-warning")).toContainText("n8n");
  await expect(dialog.getByTestId("webhook-allow-private")).toHaveCount(0);
  await dialog.getByTestId("webhook-save").click();
  await page.getByTestId("webhook-secret-shown").getByTestId("webhook-secret-shown-done").click();
  const row = card.getByTestId("webhook-row").filter({ hasText: "127.0.0.1:5678" });
  await expect(row.getByTestId("webhook-local")).toContainText("عنوان محلي");
  await expect(card.getByTestId("webhook-row").filter({ hasText: "hooks.example.com" }).getByTestId("webhook-local")).toHaveCount(0);

  await card.getByTestId("webhook-new").click();
  dialog = page.getByTestId("webhook-dialog");
  await dialog.getByTestId("webhook-url").fill("http://169.254.169.254/latest");
  await expect(dialog.getByTestId("webhook-local-warning")).toContainText("محجوز");
  await dialog.getByTestId("webhook-save").click();
  await expect(dialog.getByRole("alert")).toContainText("داخلي محجوز");
  await dialog.getByTestId("webhook-allow-private").click();
  await dialog.getByTestId("webhook-save").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => lastCall(api, "POST", "/api/webhooks")?.body).toMatchObject({ url: "http://169.254.169.254/latest", allow_private: true });
});
