import { closePopover, expect, gotoReady, loggedIn, test } from "./crm-fixtures";

const lastCompaniesCall = (api: { callsTo: (m: string, p: string) => { search: URLSearchParams }[] }) =>
  api
    .callsTo("GET", "/api/companies")
    .filter((c) => c.search.get("page_size") !== "200" && !c.search.has("has_verified_mobile"))
    .at(-1);

test.describe("الشركات", () => {
  test("grid loads server-side pages, sorts by the URL and paginates", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/companies?size=25");
    const grid = page.getByRole("table", { name: "جدول الشركات" });
    await expect(grid.getByRole("row")).toHaveCount(26); // header + 25
    await expect(page.getByTestId("pagination-range")).toHaveText("1–25 من 30");
    await expect.poll(() => lastCompaniesCall(api)?.search.get("sort")).toBe("-fit_score");
    await page.getByRole("button", { name: "الصفحة التالية" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(grid.getByRole("row")).toHaveCount(6);
    await grid.getByRole("button", { name: "المدينة" }).click();
    await expect(page).toHaveURL(/sort=city/);
    await expect.poll(() => lastCompaniesCall(api)?.search.get("sort")).toBe("city");
    // The verified-mobile column marks c1 (its contact has a mobile verified on WhatsApp).
    await gotoReady(page, "/companies");
    await expect(grid.getByRole("row", { name: /شركة باحة المشاريع/ }).getByTestId("verified-yes")).toBeVisible();

    // Two clicks on «الصفحة التالية» before the grid re-renders move two pages (shared pager, useSteps).
    await gotoReady(page, "/companies?size=10");
    await expect(page.getByTestId("pagination-range")).toHaveText("1–10 من 30");
    await page.getByRole("button", { name: "الصفحة التالية" }).evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    await expect(page).toHaveURL(/page=3/);
    await expect(page.getByTestId("pagination-range")).toHaveText("21–30 من 30");
  });

  test("filters go to the API and the URL; export links carry them", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/companies");
    const grid = page.getByRole("table", { name: "جدول الشركات" });
    await expect(grid.getByRole("row").nth(1)).toBeVisible();

    await page.getByTestId("filter-class").click();
    await page.getByRole("option", { name: /^A1/ }).click();
    await closePopover(page);
    await page.getByTestId("filter-city").click();
    await page.getByRole("option", { name: /الرياض/ }).click();
    await closePopover(page);
    await expect(page).toHaveURL(/audit_class=A1/);
    await expect(page).toHaveURL(/city=%D8%A7%D9%84%D8%B1%D9%8A%D8%A7%D8%B6/);
    await expect.poll(() => lastCompaniesCall(api)?.search.getAll("audit_class")).toEqual(["A1"]);
    await expect.poll(() => lastCompaniesCall(api)?.search.getAll("city")).toEqual(["الرياض"]);
    // One atomic look at the data rows per poll (a list of row locators taken once could still be the page before the
    // filtered response arrived).
    await expect
      .poll(async () => {
        const rows = await grid.getByRole("row").evaluateAll((els) => els.slice(1).map((el) => el.textContent ?? ""));
        return rows.length > 0 && rows.every((text) => text.includes("الرياض"));
      })
      .toBe(true);

    await page.getByLabel("بحث في الشركات").fill("باحة");
    await expect.poll(() => lastCompaniesCall(api)?.search.get("q")).toBe("باحة");
    await expect(grid.getByRole("row")).toHaveCount(2);

    await page.getByRole("button", { name: "تصدير" }).click();
    const href = (await page.getByTestId("export-xlsx").getAttribute("href")) ?? "";
    expect(href.startsWith("/api/exports/companies.xlsx?")).toBe(true);
    const qs = new URLSearchParams(href.split("?")[1]);
    expect(qs.get("audit_class")).toBe("A1");
    expect(qs.get("city")).toBe("الرياض");
    expect(qs.get("q")).toBe("باحة");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "مسح التصفية" }).click();
    await expect(page).not.toHaveURL(/audit_class/);
  });

  test("saved views: applying a view sets its filters; saving the current grid posts a new view", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/companies");
    const views = page.getByRole("navigation", { name: "العروض المحفوظة" });
    await views.getByRole("button", { name: "A1 في الرياض" }).click();
    await expect(page).toHaveURL(/view=v1/);
    await expect(views.getByRole("button", { name: "A1 في الرياض" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => lastCompaniesCall(api)?.search.getAll("audit_class")).toEqual(["A1"]);
    await expect.poll(() => lastCompaniesCall(api)?.search.getAll("city")).toEqual(["الرياض"]);

    await page.getByTestId("filter-stage").click();
    await page.getByRole("option", { name: "عميل محتمل" }).click();
    await closePopover(page);
    await page.getByRole("button", { name: "إجراءات العرض" }).click();
    await page.getByRole("menuitem", { name: "حفظ كعرض جديد" }).click();
    const dialog = page.getByRole("dialog", { name: "حفظ العرض" });
    await dialog.getByLabel("اسم العرض").fill("عملاء محتملون A1");
    await dialog.getByRole("switch", { name: "مشاركة مع الفريق" }).click();
    await dialog.getByRole("button", { name: "حفظ" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => api.callsTo("POST", "/api/views").length).toBe(1);
    const post = api.callsTo("POST", "/api/views")[0]?.body as Record<string, unknown>;
    expect(post).toMatchObject({
      entity_type: "company",
      name: "عملاء محتملون A1",
      is_shared: true,
      filters_json: { audit_class: ["A1"], city: ["الرياض"], lifecycle_stage: ["lead"] },
      sort_json: "-fit_score",
    });
    expect(Array.isArray(post.columns_json)).toBe(true);
    await expect(views.getByRole("button", { name: /عملاء محتملون A1/ })).toHaveAttribute("aria-pressed", "true");

    await views.getByRole("button", { name: "كل الشركات" }).click();
    await expect(page).not.toHaveURL(/view=/);
  });

  test("bulk bar: select rows, tag them, assign an owner, open the campaign wizard with their ids", async ({
    page,
    api,
  }) => {
    loggedIn(api);
    await gotoReady(page, "/companies");
    const grid = page.getByRole("table", { name: "جدول الشركات" });
    await grid.getByRole("checkbox", { name: "تحديد شركة باحة المشاريع للتطوير العقاري" }).click();
    await grid.getByRole("checkbox", { name: "تحديد شركة روافد العمران", exact: true }).click();
    const bar = page.getByRole("region", { name: "إجراءات على الشركات المحددة" });
    await expect(bar).toContainText("2 محدد");

    await bar.getByRole("button", { name: "وسم", exact: true }).click();
    await page.getByRole("option", { name: "أولوية" }).click();
    await expect.poll(() => api.callsTo("POST", "/api/companies/bulk").length).toBe(1);
    await expect.poll(() => api.callsTo("POST", "/api/companies/bulk")[0]?.body).toEqual({
      ids: ["c1", "c2"],
      action: "tag",
      value: "t2",
    });
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "تم تحديث 2 شركة" })).toBeVisible();
    await expect(grid.getByRole("row", { name: /شركة روافد العمران/ }).first()).toContainText("أولوية");

    await bar.getByRole("button", { name: "تعيين مالك" }).click();
    await page.getByRole("option", { name: "سارة" }).click();
    await expect.poll(() => api.callsTo("POST", "/api/companies/bulk").length).toBe(2);
    await expect.poll(() => api.callsTo("POST", "/api/companies/bulk")[1]?.body).toEqual({
      ids: ["c1", "c2"],
      action: "assign_owner",
      value: "2",
    });

    await bar.getByRole("button", { name: "إضافة إلى حملة" }).click();
    await expect(page).toHaveURL(/\/campaigns\/new\?company_ids=c1,c2$/);
  });

  test("add company dialog validates the name, posts and opens the new company", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/companies");
    await page.getByRole("button", { name: "إضافة شركة" }).first().click();
    const dialog = page.getByRole("dialog", { name: "إضافة شركة" });
    await dialog.getByRole("button", { name: "إضافة" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("هذا الحقل مطلوب");
    await dialog.getByLabel("اسم الشركة").fill("شركة الأفق الجديد");
    await dialog.getByLabel("المدينة").fill("الدمام");
    await dialog.getByLabel("الموقع الإلكتروني").fill("https://ufuq.example");
    await dialog.getByLabel("درجة الملاءمة (0–100)").fill("77");
    await dialog.getByRole("button", { name: "إضافة" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "شركة الأفق الجديد" })).toBeVisible();
    await expect.poll(() => api.callsTo("POST", "/api/companies")[0]?.body).toMatchObject({
      name: "شركة الأفق الجديد",
      city: "الدمام",
      website: "https://ufuq.example",
      fit_score: 77,
      audit_class: null,
    });
  });

  test("duplicates: merge two companies with a per-field winner", async ({ page, api }) => {
    loggedIn(api);
    await gotoReady(page, "/companies");
    await page.getByRole("link", { name: "التكرارات" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "الشركات المكررة" })).toBeVisible();
    const group = page.getByTestId("duplicate-group");
    await expect(group).toContainText("شركة روافد العمران للتطوير");
    await group.getByRole("button", { name: "دمج" }).click();
    const dialog = page.getByRole("dialog", { name: "دمج الشركات" });
    await dialog.getByRole("radio", { name: /^الموقع: https:\/\/rawafid\.example/ }).check();
    await dialog.getByRole("button", { name: "دمج الآن" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => api.callsTo("POST", "/api/companies/merge")[0]?.body).toEqual({
      primary_id: "c2",
      duplicate_ids: ["c99"],
      field_choices: { website: "c99" },
    });
    await expect(page.getByText("لا توجد تكرارات")).toBeVisible();
  });
});
