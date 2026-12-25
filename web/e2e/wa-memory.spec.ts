// الذاكرة والمعرفة — documents by kind, re-verify chip, editor with versions (PATCH = new version, restore),
// preview, create/delete, «اسأل الذاكرة», the bundle preview and the admin knowledge reload.

import { expect, gotoReady, lastCall, loggedIn, test } from "./wa-fixtures";

test("memory list: documents grouped by kind, priority and the re-verify chip, kind filter and search", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/memory");
  await expect(page.getByRole("heading", { level: 1, name: "الذاكرة والمعرفة" })).toBeVisible();
  const list = page.getByTestId("memory-list");
  const groups = list.getByTestId("memory-group");
  await expect(groups).toHaveCount(6);
  const kinds = await groups.evaluateAll((els) => els.map((e) => e.getAttribute("data-kind")));
  expect(kinds).toEqual(["product", "faq", "objection", "playbook", "style", "company_note"]);
  await expect(groups.first().getByRole("heading")).toContainText("المنتج");
  // Newest version per document only: 8 rows seeded, one is an old version.
  await expect(list.getByTestId("memory-row")).toHaveCount(7);

  const pricing = list.locator('[data-testid=memory-row][data-id="mem3"]');
  await expect(pricing).toContainText("الباقات والأسعار");
  await expect(pricing).toContainText("أولوية 1");
  await expect(pricing.getByTestId("reverify-chip")).toContainText("يحتاج إعادة تحقق");
  await expect(list.getByTestId("reverify-chip")).toHaveCount(1);
  await expect(list.locator('[data-testid=memory-row][data-id="mem2"]')).toContainText("تحقق");
  await expect(list.locator('[data-testid=memory-row][data-id="mem5"]')).toContainText("بلا تاريخ تحقق");

  await page.getByTestId("memory-kind-filter").click();
  await page.getByRole("option", { name: "أسئلة شائعة" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/memory")?.search.get("kind")).toBe("faq");
  await expect(list.getByTestId("memory-row")).toHaveCount(1);
  await expect(page).toHaveURL(/kind=faq/);

  await page.getByTestId("memory-kind-filter").click();
  await page.getByRole("option", { name: "كل الأنواع" }).click();
  await page.getByRole("searchbox", { name: "بحث في الذاكرة" }).fill("إيجار");
  await expect.poll(() => lastCall(api, "GET", "/api/memory")?.search.get("q")).toBe("إيجار");
  await expect(list.getByTestId("memory-row")).toHaveCount(1);
  await expect(list.getByTestId("memory-row")).toContainText("أسئلة شائعة عن الربط");
});

test("editor: saving creates a new version listed in the versions; an old version is restored as the newest", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/memory");
  await page.locator('[data-testid=memory-row][data-id="mem2"]').click();
  await expect(page).toHaveURL(/\/memory\/mem2$/);
  const editor = page.getByTestId("memory-editor");
  await expect(editor.getByRole("heading", { name: "نظرة عامة على منصة معمار" })).toBeVisible();
  const versions = page.getByTestId("memory-versions").getByTestId("memory-version");
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toContainText("النسخة 2");
  await expect(versions.first()).toContainText("الحالية");

  // Preview renders the Markdown safely (headings and lists, no raw markers).
  await page.getByTestId("memory-preview-toggle").click();
  const preview = editor.getByTestId("md-preview");
  await expect(preview.getByRole("heading", { name: "ما هي معمار" })).toBeVisible();
  await expect(preview.getByRole("listitem")).toHaveCount(3);
  await expect(preview).not.toContainText("##");
  await expect(preview.locator("strong")).toHaveText("استلام الوحدات");
  await page.getByTestId("memory-preview-toggle").click();

  const save = page.getByTestId("memory-save");
  await expect(save).toBeDisabled();
  await page.getByTestId("memory-body").fill("## ما هي معمار\nنص محدّث <b>بلا HTML</b>.");
  await editor.getByRole("button", { name: "تم التحقق اليوم" }).click();
  await expect(editor.getByText("تغييرات غير محفوظة")).toBeVisible();
  await save.click();

  await expect.poll(() => api.callsTo("PATCH", "/api/memory/mem2").length).toBe(1);
  const patch = lastCall(api, "PATCH", "/api/memory/mem2")?.body as Record<string, unknown>;
  expect(patch.body_md).toBe("## ما هي معمار\nنص محدّث <b>بلا HTML</b>.");
  expect(patch.verified_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(patch).not.toHaveProperty("title");
  await expect(page).not.toHaveURL(/\/memory\/mem2$/);
  await expect(versions).toHaveCount(3);
  await expect(versions.first()).toContainText("النسخة 3");
  await expect(versions.first()).toContainText("الحالية");
  await expect(page.getByTestId("memory-editor")).toHaveAttribute("data-version", "3");

  // The preview of the new body shows the tag as text (no HTML injection).
  await page.getByTestId("memory-preview-toggle").click();
  await expect(page.getByTestId("md-preview")).toContainText("<b>بلا HTML</b>");
  await expect(page.getByTestId("md-preview").locator("b")).toHaveCount(0);

  // Open version 1: read-only with a restore action.
  await versions.filter({ hasText: "النسخة 1" }).click();
  await expect(page).toHaveURL(/\/memory\/mem1$/);
  await expect(page.getByTestId("old-version")).toContainText("تعرض النسخة 1 القديمة");
  await expect(page.getByTestId("memory-save")).toHaveCount(0);
  await page.getByTestId("memory-restore").click();
  await expect.poll(() => api.callsTo("PATCH", "/api/memory/mem1").length).toBe(1);
  await expect.poll(() => (lastCall(api, "PATCH", "/api/memory/mem1")?.body as Record<string, unknown> | undefined)?.body_md).toContain("منصة لإدارة **استلام الوحدات** السكنية وتوثيق الملاحظات.");
  await expect(page.getByTestId("memory-editor")).toHaveAttribute("data-version", "4");
  await expect(versions).toHaveCount(4);
  await expect(page.getByTestId("old-version")).toHaveCount(0);
});

test("create a company note, then deactivate it after confirmation", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/memory");
  await page.getByTestId("memory-new").click();
  await expect(page).toHaveURL(/\/memory\/new$/);
  const editor = page.getByTestId("memory-editor");
  await page.getByTestId("memory-save").click();
  await expect(editor.getByText("هذا الحقل مطلوب").first()).toBeVisible();
  expect(api.callsTo("POST", "/api/memory")).toHaveLength(0);

  await page.getByTestId("memory-title").fill("باحة تسأل عن التكامل");
  await page.getByTestId("memory-kind").click();
  await page.getByRole("option", { name: "ملاحظات الشركات" }).click();
  await page.getByTestId("memory-body").fill("طلبوا عرضاً توضيحياً للتكامل مع إيجار.");
  await page.getByTestId("memory-save").click();
  await expect(editor.getByText("اختر الشركة لملاحظات الشركات")).toBeVisible();
  await editor.getByRole("combobox", { name: "الشركة" }).click();
  await page.getByRole("combobox", { name: "الشركة" }).last().fill("باحة");
  await page.getByRole("option", { name: /شركة باحة المشاريع/ }).click();
  await page.getByTestId("memory-save").click();

  await expect.poll(() => api.callsTo("POST", "/api/memory").length).toBe(1);
  await expect.poll(() => lastCall(api, "POST", "/api/memory")?.body).toMatchObject({
    kind: "company_note",
    title: "باحة تسأل عن التكامل",
    company_id: "43",
    priority: 3,
  });
  await expect(page.getByTestId("memory-editor").getByRole("heading", { name: "باحة تسأل عن التكامل" })).toBeVisible();
  const list = page.getByTestId("memory-list");
  await expect(list.locator('[data-kind="company_note"]').getByTestId("memory-row")).toHaveCount(2);

  await page.getByTestId("memory-delete").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("تعطيل هذا المستند؟");
  await dialog.getByRole("button", { name: "تعطيل" }).click();
  await expect.poll(() => api.callsTo("DELETE", /^\/api\/memory\/mem\d+$/).length).toBe(1);
  await expect(page).toHaveURL(/\/memory$/);
  await expect(list.locator('[data-kind="company_note"]').getByTestId("memory-row")).toHaveCount(1);
});

test("«اسأل الذاكرة» shows the answer with supported and unsupported cited facts; model down → unavailable card", async ({ page, api, wa }) => {
  loggedIn(api);
  await gotoReady(page, "/memory");
  await page.getByTestId("memory-tab-ask").click();
  await expect(page).toHaveURL(/tab=ask/);
  const box = page.getByTestId("memory-ask");
  await expect(box.getByTestId("ask-submit")).toBeDisabled();
  await box.getByTestId("ask-question").fill("هل تدعم المنصة ربط عقود إيجار؟");
  await box.getByTestId("ask-submit").click();

  const card = box.getByTestId("ask-answer");
  await expect(card).toContainText("نعم، تدعم المنصة الربط مع منصة إيجار");
  await expect(card).toContainText("2.3 ث");
  const facts = card.getByTestId("cited-facts").getByRole("listitem");
  await expect(facts).toHaveCount(2);
  await expect(facts.nth(0)).toHaveAttribute("data-supported", "true");
  await expect(facts.nth(0)).toContainText("موثّق");
  await expect(facts.nth(1)).toHaveAttribute("data-supported", "false");
  await expect(facts.nth(1)).toContainText("غير موثّق في الذاكرة");
  await expect(card.getByTestId("needs-team")).toContainText("ارجع إلى الفريق");
  await expect(card).toContainText("رقم غير موثق: 30");
  await expect.poll(() => lastCall(api, "POST", "/api/memory/ask")?.body).toEqual({ question: "هل تدعم المنصة ربط عقود إيجار؟", company_id: null });

  wa.ai = "unavailable";
  await box.getByTestId("ask-submit").click();
  await expect(box.getByText("الذكاء الاصطناعي غير متاح الآن")).toBeVisible();
  await expect(box.getByTestId("ask-answer")).toHaveCount(0);
  wa.ai = "ok";
  await box.getByRole("button", { name: "إعادة المحاولة" }).click();
  await expect(box.getByTestId("ask-answer")).toBeVisible();
});

test("bundle preview: tokens against the budget, wanted tags, manifest, dropped blocks and the full text", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/memory?tab=bundle");
  const panel = page.getByTestId("memory-bundle");
  await panel.getByTestId("bundle-question").fill("كم سعر الباقة؟");
  await panel.getByTestId("bundle-submit").click();
  await expect.poll(() => lastCall(api, "GET", "/api/memory/bundle")?.search.get("job")).toBe("objection_answer");
  await expect.poll(() => lastCall(api, "GET", "/api/memory/bundle")?.search.get("question")).toBe("كم سعر الباقة؟");

  const result = panel.getByTestId("bundle-result");
  await expect(result.getByTestId("bundle-meter")).toContainText("من 6,000 رمز");
  await expect(result).toContainText("pricing");
  const rows = result.getByTestId("bundle-manifest-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toContainText("الأسلوب والممنوعات › الممنوعات");
  await expect(result.getByTestId("bundle-manifest")).toContainText("product/pricing.md");
  await expect(result.getByTestId("bundle-dropped-row")).toHaveCount(1);
  await expect(result.getByTestId("bundle-dropped-row")).toContainText("دليل المتابعة بعد العرض › بعد العرض التوضيحي");
  await result.getByTestId("bundle-text").locator("summary").click();
  await expect(result.getByTestId("bundle-text").locator("pre").first()).toContainText("منصة لإدارة استلام الوحدات السكنية");

  await panel.getByTestId("bundle-job").click();
  await page.getByRole("option", { name: "التدقيق اللغوي" }).click();
  await panel.getByTestId("bundle-submit").click();
  await expect.poll(() => lastCall(api, "GET", "/api/memory/bundle")?.search.get("job")).toBe("proofread");
  await expect(rows).toHaveCount(1);
});

test("admin reloads knowledge and reads the report; an operator has no reload button", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/memory");
  await page.getByTestId("memory-reload").click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText("إعادة تحميل ملفات المعرفة؟");
  await confirm.getByRole("button", { name: "إعادة التحميل" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/memory/reload").length).toBe(1);
  const report = page.getByTestId("reload-report");
  await expect(report.getByTestId("reload-files")).toHaveText("12");
  await expect(report.getByTestId("reload-updated")).toContainText("product/pricing.md");
  await expect(report.getByTestId("reload-updated")).toContainText("2");
  await expect(report.getByTestId("reload-deactivated")).toContainText("playbooks/old.md");
  await expect(report.getByTestId("reload-errors")).toContainText("لا شيء");
  await page.getByRole("dialog").getByRole("button", { name: "إغلاق" }).last().click();
  await expect(report).toBeHidden();

  api.state.user = { ...api.state.user, role: "operator" };
  await gotoReady(page, "/memory");
  await expect(page.getByRole("heading", { level: 1, name: "الذاكرة والمعرفة" })).toBeVisible();
  await expect(page.getByTestId("memory-list").getByTestId("memory-row").first()).toBeVisible();
  await expect(page.getByTestId("memory-reload")).toHaveCount(0);
});
