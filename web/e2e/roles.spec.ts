// Roles: operators get 403 on WhatsApp logout/disconnect, company merge and memory delete, so
// those controls are hidden or disabled for them; admins keep them.

import { expect, gotoReady, loggedIn, testCrm, testWa } from "./ext-fixtures";

testWa("operator: WhatsApp disconnect/logout are not offered and memory documents cannot be deleted", async ({ page, api }) => {
  loggedIn(api);
  api.state.user = { ...api.state.user, role: "operator" };
  await gotoReady(page, "/settings/whatsapp");
  const card = page.getByTestId("wa-account-wa1");
  await card.getByRole("button", { name: /إجراءات|خيارات/ }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "قطع الاتصال", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "تسجيل الخروج", exact: true })).toHaveCount(0);
  await expect(menu.getByTestId("wa-admin-only")).toHaveText("قطع الاتصال وتسجيل الخروج لمدير النظام فقط");
  await page.keyboard.press("Escape");

  await gotoReady(page, "/memory/mem4");
  await expect(page.getByTestId("memory-editor")).toContainText("أسئلة شائعة عن الربط");
  await expect(page.getByTestId("memory-delete")).toHaveCount(0);
});

testWa("admin: WhatsApp disconnect/logout and memory delete stay available", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/whatsapp");
  await page.getByTestId("wa-account-wa1").getByRole("button", { name: /إجراءات|خيارات/ }).click();
  await expect(page.getByRole("menuitem", { name: "قطع الاتصال", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "تسجيل الخروج", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await gotoReady(page, "/memory/mem4");
  await expect(page.getByTestId("memory-editor")).toContainText("أسئلة شائعة عن الربط");
  await expect(page.getByTestId("memory-delete")).toBeVisible();
});

testCrm("operator: the merge button of duplicate groups is disabled with an explanation", async ({ page, api }) => {
  loggedIn(api);
  api.state.user = { ...api.state.user, role: "operator" };
  await gotoReady(page, "/companies/duplicates");
  const merge = page.getByTestId("merge-button").first();
  await expect(merge).toBeDisabled();
  await expect(merge).toHaveAttribute("title", "الدمج لمدير النظام فقط");
});
