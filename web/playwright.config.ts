import { availableParallelism } from "node:os";

import { defineConfig, devices } from "@playwright/test";

// Smoke tests run against `vite preview` (the production build in dist/) with every /api request mocked in the
// browser (e2e/fixtures.ts), so no backend is needed. `npm run test:e2e` builds first.
// Browsers live in cache\ms-playwright (PLAYWRIGHT_BROWSERS_PATH from scripts\env.ps1).
//
// E2E_REACT_DEV=1 (`npm run test:e2e:react-dev`) runs the same suites against an unminified React development build
// in dist-react-dev/: React's development warnings (duplicate sibling keys, invalid nesting, update loops...) are
// console errors there, which the console guard fails on. The production build strips them -- a duplicate sibling
// key once stacked inbox threads on every switch without one failing test (October 2026).
const REACT_DEV = process.env.E2E_REACT_DEV === "1";
const PORT = REACT_DEV ? 4174 : 4173;

// Each worker drives its own Chromium; more than half the logical CPUs (and more than 4) only adds contention.
// `--workers N` on the command line still overrides this.
const WORKERS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // No retries: a retry would hide a flaky test. Timing is handled by deterministic waits (e2e/fixtures.ts).
  retries: 0,
  workers: WORKERS,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "ar-SA",
    timezoneId: "Asia/Riyadh",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // The production build registers public/sw.js. Requests a service worker handles bypass page.route (the mocked
    // API), so the suites block it; e2e/pwa.spec.ts allows it to test the registration.
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1366, height: 860 },
        // Optional: PW_CHANNEL=msedge runs the installed Edge instead of the bundled Chromium.
        channel: process.env.PW_CHANNEL || undefined,
      },
    },
  ],
  webServer: {
    command: `node node_modules/vite/bin/vite.js preview ${REACT_DEV ? "--outDir dist-react-dev " : ""}--port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
