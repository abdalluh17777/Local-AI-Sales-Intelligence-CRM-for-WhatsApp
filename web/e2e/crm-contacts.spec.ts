import { expect, gotoReady, loggedIn, test } from "./crm-fixtures";

test.describe("جهات الاتصال", () => {
  test("grid: channels with kind and WhatsApp tick, filters in the URL, row opens the contact drawer", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/contacts");
    const grid = page.getByRole("table", { name: "جدول جهات الاتصال" });
    const row = grid.getByRole("row", { name: /محمد العتيبي/ });
    await expect(row).toContainText("+966551234567");
    await expect(row).toContainText("على واتساب");
    await expect(row.getByRole("link", { name: "شركة باحة المشاريع للتطوير العقاري" })).toBeVisible();

    await page.getByRole("combobox", { name: "صاحب قرار" }).click();
    await page.getByRole("option", { name: "أصحاب القرار", exact: true }).click();
    await expect(page).toHaveURL(/is_decision_maker=true/);
    await expect.poll(() => api.callsTo("GET", "/api/contacts").at(-1)?.search.get("is_decision_maker")).toBe("true");
    await expect(grid.getByRole("row")).toHaveCount(2);

    await page.getByRole("combobox", { name: "على واتساب" }).click();
    await page.getByRole("option", { name: "على واتساب", exact: true }).click();
    await expect.poll(() => api.callsTo("GET", "/api/contacts").at(-1)?.search.get("has_whatsapp")).toBe("true");

    await grid.getByRole("button", { name: "محمد العتيبي" }).click();
    await expect(page).toHaveURL(/contact=p1/);
    const drawer = page.getByTestId("contact-drawer");
    await expect(drawer.getByRole("heading", { name: "محمد العتيبي" })).toBeVisible();
    await expect(drawer.getByTestId("channel-ch1")).toContainText("على واتساب");
    await drawer.getByRole("button", { name: "إغلاق" }).first().click();
    await expect(page).not.toHaveURL(/contact=/);
  });

  test("paste box falls back to the manual form when the AI is unavailable", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/contacts");
    await page.getByRole("button", { name: "إضافة جهة اتصال" }).click();
    const drawer = page.getByTestId("contact-drawer");
    await drawer.getByLabel("النص الملصق").fill("م. فهد الدوسري — مدير المشتريات — 0559998887");
    await drawer.getByRole("button", { name: "استخراج" }).click();
    await expect(drawer.getByTestId("paste-notice")).toHaveText(
      "الذكاء الاصطناعي غير متاح الآن — أدخل البيانات يدوياً في النموذج أدناه.",
    );
    await expect.poll(() => api.callsTo("POST", "/api/ai/extract-contacts")[0]?.body).toEqual({
      text: "م. فهد الدوسري — مدير المشتريات — 0559998887",
      company_id: null,
    });
    await expect(drawer.getByLabel("الاسم الكامل")).toBeFocused();

    await drawer.getByLabel("الاسم الكامل").fill("فهد الدوسري");
    await drawer.getByLabel("الدور / المسمى").fill("مدير المشتريات");
    await drawer.getByRole("combobox", { name: "الشركة" }).click();
    await page
      .getByRole("option", { name: /شركة روافد العمران/ })
      .first()
      .click();
    await drawer.getByLabel("رقم أو بريد (اختياري)").fill("0559998887");
    await drawer.getByRole("button", { name: "إضافة", exact: true }).click();
    await expect(drawer.getByRole("heading", { name: "فهد الدوسري" })).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/contacts")[0]?.body).toMatchObject({
      full_name: "فهد الدوسري",
      role: "مدير المشتريات",
      company_id: "c2",
      channels: [{ value_raw: "0559998887", is_primary: true }],
    });
    await expect(drawer.getByText("+966559998887")).toBeVisible();
  });

  test("paste box: AI candidates with confidence chips create the chosen contacts", async ({ page, api, crm }) => {
    loggedIn(api);
    crm.ai = [
      {
        name: "ريم الحربي",
        role: "مديرة التسويق",
        phones: ["0551112233"],
        phones_e164: ["+966551112233"],
        emails: ["reem@rawafid.example"],
        confidence: 0.9,
      },
      {
        name: "سلطان",
        role: null,
        phones: ["0503334444"],
        phones_e164: ["+966503334444"],
        emails: [],
        confidence: 0.4,
      },
    ];
    await gotoReady(page, "/contacts");
    await page.getByRole("button", { name: "إضافة جهة اتصال" }).click();
    const drawer = page.getByTestId("contact-drawer");
    await drawer
      .getByLabel("النص الملصق")
      .fill("ريم الحربي مديرة التسويق 0551112233 reem@rawafid.example / سلطان 0503334444");
    await drawer.getByRole("button", { name: "استخراج" }).click();
    const candidates = drawer.getByTestId("paste-candidate");
    await expect(candidates).toHaveCount(2);
    await expect(candidates.first()).toContainText("الثقة 90%");
    await expect(candidates.first()).toContainText("+966551112233");
    await drawer.getByRole("checkbox", { name: "اختيار سلطان" }).click();
    await drawer.getByRole("button", { name: "إضافة المحدد (1)" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "أضيفت 1 جهة اتصال" })).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/contacts")).toHaveLength(1);
    const posts = api.callsTo("POST", "/api/contacts");
    expect(posts[0]?.body).toMatchObject({
      full_name: "ريم الحربي",
      role: "مديرة التسويق",
      channels: [
        { value_raw: "0551112233", source: "ai_extract", confidence: 0.9 },
        { value_raw: "reem@rawafid.example", kind: "email", source: "ai_extract", confidence: 0.9 },
      ],
    });
  });

  test("bulk WhatsApp check of the selected contacts' phone numbers (and the gateway-down message)", async ({
    page,
    api,
    crm,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/contacts");
    const grid = page.getByRole("table", { name: "جدول جهات الاتصال" });
    await grid.getByRole("checkbox", { name: "تحديد الرقم العام" }).click();
    await grid.getByRole("checkbox", { name: "تحديد سارة القحطاني" }).click();
    const bar = page.getByRole("region", { name: "إجراءات على جهات الاتصال المحددة" });
    await bar.getByRole("button", { name: "تحقق من واتساب للمحدد" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "تم التحقق: 3 من 3 على واتساب" })).toBeVisible();
    // the landline too: every phone type is checkable
    await expect.poll(() => api.callsTo("POST", "/api/wa/check")[0]?.body).toEqual({ channel_ids: ["ch3", "ch4", "ch5"] });

    crm.wa = "unavailable";
    await bar.getByRole("button", { name: "تحقق من واتساب للمحدد" }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "البوابة غير متاحة" })).toBeVisible();
  });
});
