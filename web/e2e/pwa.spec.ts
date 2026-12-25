// PWA (production build served by `vite preview`): the manifest (Arabic, RTL, icons), the service worker
// registration (app shell cached, /api never touched) and the «تثبيت التطبيق» button driven by beforeinstallprompt.

import { REACT_DEV } from "./fixtures";
import { expect, gotoPublic, gotoReady, loggedIn, reloadReady, testBase as test } from "./ext-fixtures";

test.use({ serviceWorkers: "allow" });

test("manifest is served with the Arabic RTL name, standalone display and 192/512 icons", async ({ page, request }) => {
  await gotoPublic(page, "/login");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/manifest.webmanifest");
  const res = await request.get("/manifest.webmanifest");
  expect(res.ok()).toBe(true);
  const manifest = (await res.json()) as Record<string, unknown>;
  expect(manifest).toMatchObject({ name: "Local AI Sales Intelligence CRM for WhatsApp", short_name: "AI Sales CRM", dir: "rtl", lang: "ar", display: "standalone", start_url: "/" });
  const icons = manifest.icons as { src: string; sizes: string; purpose?: string }[];
  expect(icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  for (const icon of icons.filter((i) => i.src.endsWith(".png"))) {
    const png = await request.get(icon.src);
    expect(png.ok(), icon.src).toBe(true);
    expect(png.headers()["content-type"]).toContain("image/png");
  }
  expect((await request.get("/sw.js")).ok()).toBe(true);
});

test("service worker registers in production, caches the shell and never answers /api", async ({ page, api }) => {
  test.skip(REACT_DEV, "the service worker is registered by production builds only");
  loggedIn(api);
  await gotoReady(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: "اليوم" })).toBeVisible();
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(new URL(scope).pathname).toBe("/");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cache = await caches.open("salesai-shell-v1");
        const keys = (await cache.keys()).map((r) => new URL(r.url).pathname);
        return keys.includes("/") && keys.some((k) => k.startsWith("/assets/")) && keys.some((k) => k.startsWith("/fonts/"));
      }),
    )
    .toBe(true);
  // Once the worker controls the page, API calls still reach the (mocked) API and nothing of /api is cached.
  await reloadReady(page);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const before = api.callsTo("GET", "/api/auth/me").length;
  await reloadReady(page);
  await expect.poll(() => api.callsTo("GET", "/api/auth/me").length).toBeGreaterThan(before);
  const apiCached = await page.evaluate(async () => {
    const cache = await caches.open("salesai-shell-v1");
    return (await cache.keys()).some((r) => new URL(r.url).pathname.startsWith("/api/"));
  });
  expect(apiCached).toBe(false);
});

test("«تثبيت التطبيق» in الإعدادات › عام is disabled until the browser offers the prompt, then installs", async ({ page, api }) => {
  loggedIn(api);
  await gotoReady(page, "/settings/general");
  const card = page.getByTestId("install-card");
  const button = card.getByTestId("install-app");
  await expect(button).toBeDisabled();
  await expect(card.getByTestId("install-status")).toContainText("Chrome أو Edge");
  await page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
    e.prompt = () => Promise.resolve();
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText("بدأ تثبيت التطبيق")).toBeVisible();
  await expect(card.getByTestId("install-status")).toHaveText("التطبيق مثبت على هذا الجهاز");
});
