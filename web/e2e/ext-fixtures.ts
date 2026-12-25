// Extra fixtures: the integrations mock (e2e/ext-mock) layered on top of each existing mock stack. The `ext` fixture
// depends on the layer below so its page.route is registered last and answers first; anything it does not know
// falls back to the CRM / WhatsApp / base mock.
//   testBase — base mock (auth, shell, settings, notifications) + integrations
//   testCrm  — base + CRM (companies, contacts, tasks…) + integrations
//   testWa   — base + WhatsApp/campaigns/AI + integrations

import { test as baseTest, expect, gotoPublic, gotoReady, reloadPublic, reloadReady, signIn, waitForShell, type MockApi } from "./fixtures";
import { closePopover, test as crmTest } from "./crm-fixtures";
import { installExt, type ExtState } from "./ext-mock";
import { lastCall, loggedIn, test as waTest } from "./wa-fixtures";

export const testBase = baseTest.extend<{ ext: ExtState }>({
  ext: [async ({ page, api }, use) => use(await installExt(page, api)), { auto: true }],
});

export const testCrm = crmTest.extend<{ ext: ExtState }>({
  ext: [
    async ({ page, api, crm }, use) => {
      void crm;
      await use(await installExt(page, api));
    },
    { auto: true },
  ],
});

export const testWa = waTest.extend<{ ext: ExtState }>({
  ext: [
    async ({ page, api, wa }, use) => {
      void wa;
      await use(await installExt(page, api));
    },
    { auto: true },
  ],
});

export { closePopover, expect, gotoPublic, gotoReady, lastCall, loggedIn, reloadPublic, reloadReady, signIn, waitForShell };
export type { MockApi, ExtState };
