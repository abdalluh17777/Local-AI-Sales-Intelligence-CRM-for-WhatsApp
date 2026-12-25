import { expect, gotoReady, lastCall, loggedIn, test } from "./wa-fixtures";

test("sequences list shows steps and enrollment counts; the builder saves two reordered steps", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/sequences");
  await expect(page.getByRole("heading", { level: 1, name: "التسلسلات" })).toBeVisible();
  const table = page.getByRole("table", { name: "قائمة التسلسلات" });
  const row = table.getByRole("row").filter({ hasText: "متابعة بعد الافتتاحية" });
  await expect(row.locator('[data-col="steps"]')).toHaveText("2");
  await expect(row.locator('[data-state="active"]')).toContainText("1");
  await expect(row.locator('[data-state="stopped_reply"]')).toContainText("توقف بالرد");
  await expect(row.locator('[data-state="completed"]')).toContainText("1");

  await page.getByRole("link", { name: "تسلسل جديد" }).first().click();
  await expect(page).toHaveURL(/\/sequences\/new$/);
  await expect(page.getByRole("heading", { level: 1, name: "تسلسل جديد" })).toBeVisible();
  await page.getByLabel("اسم التسلسل").fill("متابعة الحملات الباردة");

  // The stop-on-reply switch is always on and locked.
  const stop = page.getByRole("switch", { name: /إيقاف عند الرد/ });
  await expect(stop).toBeChecked();
  await expect(stop).toBeDisabled();

  await page.getByTestId("add-step").click();
  await page.getByTestId("add-step").click();
  const rows = page.getByTestId("step-row");
  await expect(rows).toHaveCount(2);

  await rows.nth(0).getByTestId("step-delay").fill("2");
  await rows.nth(0).getByTestId("step-template").click();
  await page.getByRole("option", { name: "متابعة بعد 3 أيام — متابعة" }).click();

  await rows.nth(1).getByTestId("step-delay").fill("5");
  await rows.nth(1).getByTestId("step-relative").click();
  await page.getByRole("option", { name: "بعد القراءة" }).click();
  await rows.nth(1).getByTestId("step-template").click();
  await page.getByRole("option", { name: "رد: شكراً على الاهتمام — رد" }).click();
  await expect(rows.nth(1)).toContainText("تُرسل بعد 5 أيام من قراءة الخطوة السابقة");

  await page.getByRole("button", { name: "نقل الخطوة 2 للأعلى" }).click();
  await expect(rows.nth(0).getByTestId("step-delay")).toHaveValue("5");
  await expect(rows.nth(1).getByTestId("step-delay")).toHaveValue("2");
  // Focus stays on the moved step's move button.
  await expect(page.getByRole("button", { name: "نقل الخطوة 1 للأسفل" })).toBeFocused();

  await page.getByTestId("save-sequence").click();
  await expect(page).toHaveURL(/\/sequences\/sq\d+$/);
  await expect.poll(() => lastCall(api, "POST", "/api/sequences")?.body).toEqual({
    name: "متابعة الحملات الباردة",
    description: null,
    is_active: true,
    steps: [
      { delay_days: 5, relative_to: "read", template_id: "t4" },
      { delay_days: 2, relative_to: "send", template_id: "t3" },
    ],
  });
  await expect(page.getByRole("heading", { level: 1, name: "متابعة الحملات الباردة" })).toBeVisible();
  await expect(page.getByRole("button", { name: "تسجيل شركات" })).toBeVisible();
});

test("builder validates steps, reorders with the keyboard (dnd-kit) and saves with PATCH", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/sequences/sq1");
  await expect(page.getByRole("heading", { level: 1, name: "متابعة بعد الافتتاحية" })).toBeVisible();
  const rows = page.getByTestId("step-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByTestId("step-template")).toContainText("متابعة بعد 3 أيام");

  // A step without a template blocks the save.
  await page.getByTestId("add-step").click();
  await page.getByTestId("save-sequence").click();
  await expect(rows.nth(2).getByText("اختر قالباً لهذه الخطوة")).toBeVisible();
  expect(api.callsTo("PATCH", "/api/sequences/sq1")).toHaveLength(0);
  await page.getByRole("button", { name: "حذف الخطوة 3" }).click();
  await expect(rows).toHaveCount(2);

  // Keyboard drag: space picks up, arrow down moves, space drops.
  // Each key waits for dnd-kit's announcement so the steps do not race on a loaded machine.
  const live = page.locator('[id^="DndLiveRegion"]');
  await rows.nth(0).getByTestId("step-drag").focus();
  await page.keyboard.press("Space");
  await expect(live).toContainText(/التُقطت الخطوة 1|الخطوة 1 فوق الموضع 1/);
  // The KeyboardSensor attaches its keydown listener in a setTimeout(0) after the pick-up: let that timer run first.
  await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  await page.keyboard.press("ArrowDown");
  await expect(live).toContainText("الخطوة 1 فوق الموضع 2");
  await page.keyboard.press("Space");
  await expect(live).toContainText("أُفلتت الخطوة 1 في الموضع 2");
  await expect(rows.nth(0).getByTestId("step-template")).toContainText("رد: شكراً على الاهتمام");
  await expect(page.getByTestId("unsaved")).toBeVisible();

  await page.getByTestId("save-sequence").click();
  await expect.poll(() => lastCall(api, "PATCH", "/api/sequences/sq1")?.body).toEqual({
    name: "متابعة بعد الافتتاحية",
    description: "متابعتان بعد رسالة الحملة الأولى",
    is_active: true,
    steps: [
      { delay_days: 4, relative_to: "read", template_id: "t4" },
      { delay_days: 3, relative_to: "send", template_id: "t3" },
    ],
  });
  await expect(page.getByTestId("unsaved")).toBeHidden();
});

test("enroll dialog: companies are enrolled, skipped ones show their reasons; campaign recipients by status", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/sequences/sq1");
  await page.getByTestId("open-enroll").click();
  const dialog = page.getByRole("dialog", { name: "تسجيل في التسلسل" });
  await expect(dialog).toBeVisible();

  for (const [q, name] of [
    ["ريحان", "شركة ريحان العقارية"],
    ["سنام", "شركة سنام العقارية"],
    ["الأفق", "مجموعة الأفق للتطوير"],
    ["اختبار", "شركة اختبار"],
  ]) {
    await dialog.getByTestId("enroll-company-picker").click();
    await page.getByPlaceholder("ابحث عن شركة بالاسم…").fill(q);
    await page.getByRole("option", { name: new RegExp(name) }).click();
  }
  const chosen = dialog.getByTestId("enroll-companies").getByRole("listitem");
  await expect(chosen).toHaveCount(4);
  await dialog.getByRole("button", { name: "إزالة شركة اختبار" }).click();
  await expect(chosen).toHaveCount(3);

  await dialog.getByTestId("enroll-submit").click();
  const result = dialog.getByTestId("enroll-result");
  await expect(result).toContainText("سُجّلت 1 شركة في التسلسل");
  await expect.poll(() => lastCall(api, "POST", "/api/sequences/sq1/enroll")?.body).toEqual({ company_ids: ["42", "45", "46"] });
  await expect(result.getByTestId("skip-row").filter({ hasText: "شركة ريحان العقارية" })).toContainText("مسجّلة مسبقاً في هذا التسلسل");
  await expect(result.getByTestId("skip-row").filter({ hasText: "شركة سنام العقارية" })).toContainText("ألغى الاشتراك أو الرقم محظور");

  await dialog.getByRole("button", { name: "تسجيل المزيد" }).click();
  await dialog.getByRole("tab", { name: "من حملة" }).click();
  await dialog.getByTestId("enroll-campaign").click();
  await page.getByRole("option", { name: "حملة الرياض A1 — أكتوبر" }).click();
  await expect(dialog.getByRole("checkbox", { name: "قُرئت" })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "قُرئت" }).click();
  await dialog.getByTestId("enroll-submit").click();
  await expect(result).toContainText("سُجّلت 0 شركة في التسلسل");
  await expect.poll(() => lastCall(api, "POST", "/api/sequences/sq1/enroll")?.body).toEqual({ campaign_id: "c1", recipient_status: ["sent", "delivered"] });
  await expect(result.getByTestId("skip-row")).toContainText("مسجّلة مسبقاً في هذا التسلسل");
  await expect.poll(() => api.callsTo("GET", "/api/campaigns")[0]?.search.get("page_size")).toBe("100");

  await dialog.getByRole("button", { name: "تم" }).click();
  await expect(dialog).toBeHidden();
  const table = page.getByRole("table", { name: "تسجيلات التسلسل" });
  await expect(table.getByRole("row").filter({ hasText: "مجموعة الأفق للتطوير" })).toContainText("نشط");
});

test("enrollments: the state filter goes to the server and an active enrollment can be stopped", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/sequences/sq1");
  const table = page.getByRole("table", { name: "تسجيلات التسلسل" });
  await expect(table.getByRole("row")).toHaveCount(5);
  const roshan = table.getByRole("row").filter({ hasText: "شركة ريحان العقارية" });
  await expect(roshan.getByTestId("enrollment-step")).toContainText("1/2");
  await expect(roshan).toContainText("محمد العتيبي");
  await expect(table.getByRole("row").filter({ hasText: "شركة باحة المشاريع" })).toContainText("ردّ العميل");
  await expect(table.getByRole("row").filter({ hasText: "شركة باحة المشاريع" }).getByRole("button", { name: /إيقاف/ })).toHaveCount(0);
  await expect.poll(() => lastCall(api, "GET", "/api/enrollments")?.search.get("sequence_id")).toBe("sq1");

  await page.getByTestId("enrollment-state").click();
  await page.getByRole("option", { name: "نشط" }).click();
  await expect.poll(() => lastCall(api, "GET", "/api/enrollments")?.search.get("state")).toBe("active");
  await expect(table.getByRole("row")).toHaveCount(2);

  await roshan.getByRole("button", { name: "إيقاف تسجيل شركة ريحان العقارية" }).click();
  const dialog = page.getByRole("dialog", { name: "إيقاف هذا التسجيل؟" });
  await expect(dialog).toContainText("شركة ريحان العقارية");
  await dialog.getByRole("button", { name: "إيقاف" }).click();
  await expect.poll(() => api.callsTo("POST", "/api/enrollments/e1/stop").length).toBe(1);
  await expect(page.getByText("لا توجد تسجيلات بهذه الحالة")).toBeVisible();

  await page.getByTestId("enrollment-state").click();
  await page.getByRole("option", { name: "كل الحالات" }).click();
  await expect(roshan).toContainText("أُوقف يدوياً");
  await expect(roshan).toContainText("يدوياً");
});

test("deleting a sequence with active enrollments shows the 409 message; the builder fits 390 px", async ({ page, api }) => {
  loggedIn(api);
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, "/sequences/sq1");
  await expect(page.getByRole("heading", { level: 1, name: "متابعة بعد الافتتاحية" })).toBeVisible();
  await expect(page.getByTestId("step-row")).toHaveCount(2);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "حذف التسلسل" }).click();
  const dialog = page.getByRole("dialog", { name: "حذف هذا التسلسل؟" });
  await dialog.getByRole("button", { name: "حذف التسلسل" }).click();
  await expect(dialog.getByTestId("delete-error")).toHaveText("أوقف التسجيلات النشطة قبل حذف التسلسل");
  await dialog.getByRole("button", { name: "إلغاء" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/sequences\/sq1$/);
});
