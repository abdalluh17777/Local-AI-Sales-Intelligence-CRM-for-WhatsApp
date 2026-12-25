// Campaigns and templates: a held send («معلّق») in the monitor, recipient reasons held (red) and
// sent_during_reply (yellow) with the reply text, delete for review/completed/aborted campaigns, and archiving a
// template that cannot be deleted (409 template_in_use → DELETE ?archive=1, else PATCH is_active=false).

import { campaignRecord, seedRunningRecipients } from "./wa-mock/campaigns";
import type { Rec } from "./wa-mock/core";
import { expect, gotoReady, lastCall, loggedIn, testWa as test } from "./ext-fixtures";

test("monitor: a held send shows «معلّق»; recipient reasons held (red) and sent_during_reply (yellow) with the reply", async ({ page, api, wa }) => {
  loggedIn(api);
  seedRunningRecipients(wa.campaignsArea);
  const rows = wa.campaignsArea.recipients;
  const held = rows.find((r) => r.id === "c1-r8") as Rec;
  held.preflight = {
    ...(held.preflight as Rec),
    hold: { message_id: "m21", keyword: "إلغاء" },
    reasons: [{ code: "held", level: "red", message_ar: "موقوف مؤقتاً: طلب إلغاء محتمل بانتظار قرار المشغل" }],
    color: "red",
  };
  const during = rows.find((r) => r.id === "c1-r1") as Rec;
  during.preflight = { ...(during.preflight as Rec), reasons: [{ code: "sent_during_reply", level: "yellow", message_ar: "أُرسلت الرسالة أثناء وصول رد العميل" }] };
  during.reply_text = "وصلت رسالتكم، كنت أكتب لكم الآن";

  await gotoReady(page, "/campaigns/c1");
  const next = page.getByTestId("next-sends");
  const heldRow = next.getByRole("listitem").filter({ has: page.getByTestId("held-chip") });
  await expect(heldRow).toHaveCount(1);
  await expect(heldRow.getByTestId("held-chip")).toHaveText("معلّق");
  await expect(heldRow).not.toContainText("suspected_opt_out"); // the code is never shown raw

  const table = page.getByRole("table", { name: "المستلمون" });
  const redReason = table.locator('[data-reason="held"]');
  await expect(redReason).toHaveAttribute("data-level", "red");
  await expect(redReason).toContainText("طلب إلغاء محتمل");
  const yellow = table.locator('[data-reason="sent_during_reply"]');
  await expect(yellow).toHaveAttribute("data-level", "yellow");
  await expect(yellow).toHaveClass(/bg-warn-soft/);
  await expect(table.getByTestId("recipient-reply")).toHaveText("وصلت رسالتكم، كنت أكتب لكم الآن");
});

test("campaign list: delete is offered for review, completed and aborted campaigns, never for running ones", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.campaignsArea.campaigns.push(campaignRecord("c8", "حملة ملغاة قديمة", "aborted", { counts: { total: 3, sent: 1 } }));
  await gotoReady(page, "/campaigns");
  const table = page.getByRole("table", { name: "الحملات" });
  const running = table.getByRole("row").filter({ hasText: "حملة الرياض A1 — أكتوبر" });
  await expect(running).toBeVisible();
  await expect(running.getByRole("button", { name: "حذف" })).toHaveCount(0);
  await expect(table.getByRole("row").filter({ hasText: "حملة جدة التجريبية" }).getByRole("button", { name: "حذف" })).toBeVisible();

  await table.getByRole("row").filter({ hasText: "حملة ملغاة قديمة" }).getByRole("button", { name: "حذف" }).click();
  const dialog = page.getByRole("dialog", { name: "حذف الحملة؟" });
  await expect(dialog).toContainText("الرسائل المرسلة تبقى في صندوق الوارد");
  await dialog.getByRole("button", { name: "حذف" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => api.callsTo("DELETE", "/api/campaigns/c8")).toHaveLength(1);
  await expect(page.getByText("حُذفت الحملة")).toBeVisible();
});

test("template in use: the 409 offers «أرشفة القالب», which archives it (DELETE ?archive=1, else is_active=false)", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/templates/t1");
  await page.getByRole("button", { name: "حذف القالب" }).click();
  const dialog = page.getByRole("dialog", { name: "حذف هذا القالب؟" });
  await dialog.getByRole("button", { name: "حذف القالب" }).click();
  await expect(dialog.getByTestId("delete-error")).toHaveText("القالب مستخدم في حملة أو تسلسل");
  const offer = dialog.getByTestId("archive-offer");
  await expect(offer).toContainText("يمكنك أرشفته");
  await offer.getByRole("button", { name: "أرشفة القالب" }).click();
  await expect(page).toHaveURL(/\/templates$/);
  await expect(page.getByText("أُرشف القالب")).toBeVisible();
  await expect.poll(() => api.callsTo("DELETE", "/api/templates/t1").at(-1)?.search.get("archive")).toBe("1");
  // This mock API predates ?archive=1 (it answers 409 again): the screen falls back to deactivating the template.
  await expect.poll(() => lastCall(api, "PATCH", "/api/templates/t1")?.body).toEqual({ is_active: false });
});
