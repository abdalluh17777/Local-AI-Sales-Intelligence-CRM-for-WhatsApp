// CRM test fixtures: the base fake API from ./fixtures plus an in-memory CRM (companies, contacts, deals,
// tasks, settings sections) served by a second page.route handler. Playwright runs the most recently registered
// route first, so these handlers answer CRM paths and `route.fallback()` hands everything else (auth, shifts,
// settings, notifications…) to the base mock. The navigation helpers (gotoReady, reloadReady, gotoPublic…) are
// re-exported from ./fixtures.

import type { Page } from "@playwright/test";

import { test as base, expect, gotoPublic, gotoReady, reloadPublic, reloadReady, waitForShell, type MockApi } from "./fixtures";
import type { Ctx, Handler } from "./crm-mock/core";
import { handleCompanies } from "./crm-mock/companies";
import { handleContacts } from "./crm-mock/contacts";
import { handleDeals } from "./crm-mock/deals";
import { handlePipelines } from "./crm-mock/pipelines";
import { handleSettings } from "./crm-mock/settings";
import { createCrmState, type CrmState, type Rec } from "./crm-mock/state";
import { handleTasks } from "./crm-mock/tasks";
import { handleTimeline } from "./crm-mock/timeline";
import { handleToday } from "./crm-mock/today";

export type { CrmState, Rec };

const HANDLERS: Handler[] = [
  handleToday,
  handleCompanies,
  handleContacts,
  handlePipelines,
  handleDeals,
  handleTasks,
  handleTimeline,
  handleSettings,
];

export const test = base.extend<{ crm: CrmState }>({
  crm: [
    async ({ page, api }, use) => {
      const crm = createCrmState();
      await page.route("**/api/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (!api.state.loggedIn || url.pathname === "/api/ws") return route.fallback();
        let body: Rec;
        let raw: string;
        try {
          raw = req.postData() ?? "";
        } catch {
          raw = "";
        }
        try {
          const parsed: unknown = raw ? JSON.parse(raw) : {};
          body = parsed && typeof parsed === "object" ? (parsed as Rec) : {};
        } catch {
          body = {};
        }
        // Recorded before the response is fulfilled (as the base mock does), so once the UI shows the result of a
        // request, api.callsTo already lists it.
        let recorded = false;
        const record = () => {
          if (recorded) return;
          recorded = true;
          api.state.calls.push({
            method: req.method(),
            path: url.pathname,
            search: url.searchParams,
            body: raw && !raw.startsWith("--") ? body : raw,
          });
        };
        const ctx: Ctx = {
          route,
          req,
          method: req.method(),
          path: url.pathname,
          url,
          body,
          raw,
          crm,
          api,
          q: (k) => url.searchParams.get(k),
          qa: (k) => url.searchParams.getAll(k).filter(Boolean),
          reply: async (status, data, contentType = "application/json") => {
            record();
            await route.fulfill({
              status,
              contentType,
              body:
                data === undefined
                  ? ""
                  : typeof data === "string" && contentType !== "application/json"
                    ? data
                    : JSON.stringify(data),
            });
            return true;
          },
          fail: async (status, code, message_ar, detail = null) => {
            record();
            await route.fulfill({
              status,
              contentType: "application/json",
              body: JSON.stringify({ error: { code, message_ar, detail } }),
            });
            return true;
          },
        };
        for (const handle of HANDLERS) {
          if (await handle(ctx)) {
            record(); // a handler that answered without ctx.reply / ctx.fail
            return;
          }
        }
        return route.fallback();
      });
      await use(crm);
    },
    { auto: true },
  ],
});

export { expect, gotoPublic, gotoReady, reloadPublic, reloadReady, waitForShell };
export type { MockApi };

/** Presses Escape and waits until no popover is open (avoids racing Radix's focus return on slow machines). */
export async function closePopover(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
}

/** Signed-in session for CRM tests (the base mock's admin). */
export function loggedIn(api: MockApi) {
  api.state.loggedIn = true;
}
