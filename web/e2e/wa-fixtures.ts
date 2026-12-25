// WhatsApp test fixtures: the base fake API from ./fixtures plus an in-memory WhatsApp/campaigns/AI backend served by a
// second page.route handler (Playwright runs the most recently registered route first; `route.fallback()` hands
// everything else — auth, shifts, settings, notifications, health — to the base mock). The navigation helpers
// (gotoReady, reloadReady, gotoPublic…) are re-exported from ./fixtures.
// Live events go through the base mock's fake WebSocket: `await api.sendLive("wa.connection", {...})`.

import { test as base, expect, gotoPublic, gotoReady, reloadPublic, reloadReady, waitForShell, type MockApi } from "./fixtures";
import { handleAccounts } from "./wa-mock/accounts";
import { handleAi } from "./wa-mock/ai";
import { handleCampaigns } from "./wa-mock/campaigns";
import type { Ctx, Handler, Rec } from "./wa-mock/core";
import { handleInbox } from "./wa-mock/inbox";
import { handleMemory } from "./wa-mock/memory";
import { handleReports } from "./wa-mock/reports";
import { handleSequences } from "./wa-mock/sequences";
import { createWaState, type WaState } from "./wa-mock/state";
import { handleTemplates } from "./wa-mock/templates";

export type { Rec, WaState };

const HANDLERS: Handler[] = [
  handleAccounts,
  handleInbox,
  handleAi,
  handleTemplates,
  handleCampaigns,
  handleSequences,
  handleMemory,
  handleReports,
];

export const test = base.extend<{ wa: WaState }>({
  wa: [
    async ({ page, api }, use) => {
      const wa = createWaState();
      await page.route("**/api/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (!api.state.loggedIn || url.pathname === "/api/ws") return route.fallback();
        let raw: string;
        try {
          raw = req.postData() ?? "";
        } catch {
          raw = "";
        }
        let body: Rec;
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
          api.state.calls.push({ method: req.method(), path: url.pathname, search: url.searchParams, body: raw && !raw.startsWith("--") ? body : raw });
        };
        const ctx: Ctx = {
          route,
          req,
          method: req.method(),
          path: url.pathname,
          url,
          body,
          raw,
          wa,
          api,
          q: (k) => url.searchParams.get(k),
          qa: (k) => url.searchParams.getAll(k).filter(Boolean),
          reply: async (status, data, contentType = "application/json") => {
            record();
            await route.fulfill({
              status,
              contentType,
              body: data === undefined ? "" : typeof data === "string" && contentType !== "application/json" ? data : JSON.stringify(data),
            });
            return true;
          },
          fail: async (status, code, message_ar, detail = null) => {
            record();
            await route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: { code, message_ar, detail } }) });
            return true;
          },
          match: (re) => {
            const m = re.exec(url.pathname);
            return m ? m.slice(1).map((g) => decodeURIComponent(g ?? "")) : null;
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
      await use(wa);
    },
    { auto: true },
  ],
});

export { expect, gotoPublic, gotoReady, reloadPublic, reloadReady, waitForShell };
export type { MockApi };

/** Signed-in session (the base mock's admin). */
export function loggedIn(api: MockApi) {
  api.state.loggedIn = true;
}

/** Last recorded call to `method path` (string or regex), or undefined. */
export function lastCall(api: MockApi, method: string, path: string | RegExp) {
  const calls = api.callsTo(method, path);
  return calls[calls.length - 1];
}
