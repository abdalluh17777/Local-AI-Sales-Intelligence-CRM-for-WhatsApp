// The model keeper (api/app/ai/keeper.py) loads the model on the GPU when the CRM starts and keeps it loaded. The
// top-bar model dot follows the `ollama` health component: amber «يُحمَّل» while the load is in flight, green once
// loaded, red when it could not load, with the API's Arabic message_ar in the tooltip. Settings › الذكاء الاصطناعي
// shows when the model was loaded / last kept alive and the keep_loaded switch.

import { expect, gotoReady, lastCall, loggedIn, reloadReady, testBase, testWa } from "./ext-fixtures";

const LOADING = "جارٍ تحميل النموذج على كرت الشاشة…";
const LOADED = "النموذج محمّل على كرت الشاشة (100 %)";
const FAILED = "تعذر التحميل: لا تتسع ذاكرة كرت الشاشة للنموذج، ولا يُحمَّل على المعالج أبدًا.";

testBase("model dot: amber while the keeper loads the model, green when loaded, red when the load failed", async ({ page, api }) => {
  loggedIn(api);
  const ollama = (component: Record<string, unknown>) => {
    api.state.health = {
      ...api.state.health,
      components: {
        ...(api.state.health.components as Record<string, unknown>),
        ollama: { model: "crm-assistant", installed: true, keep_loaded: true, warmed_at: null, last_ping_at: null, ...component },
      },
    };
  };

  ollama({ status: "ok", loaded: false, loading: true, message_ar: LOADING });
  await gotoReady(page, "/");
  let dot = page.getByTestId("model-dot");
  await expect(dot).toHaveAttribute("data-tone", "warn");
  await expect(dot).toHaveAttribute("aria-label", "النموذج: يُحمَّل");
  await dot.hover();
  await expect(page.getByTestId("model-tooltip")).toContainText(LOADING);
  await expect(page.locator("[data-banner]")).toHaveCount(0); // loading is not a failure: no banner

  ollama({
    status: "ok",
    loaded: true,
    loading: false,
    gpu_percent: 100,
    vram_gb: 7.2,
    warmed_at: "2026-10-04T03:33:10+00:00",
    last_ping_at: "2026-10-04T03:43:10+00:00",
    message_ar: LOADED,
  });
  await reloadReady(page);
  dot = page.getByTestId("model-dot");
  await expect(dot).toHaveAttribute("data-tone", "ok");
  await dot.hover();
  await expect(page.getByTestId("model-tooltip")).toContainText(LOADED);
  await expect(page.locator("[data-banner]")).toHaveCount(0);

  ollama({ status: "error", loaded: false, loading: false, load_error: "gpu_memory", message_ar: FAILED });
  await reloadReady(page);
  dot = page.getByTestId("model-dot");
  await expect(dot).toHaveAttribute("data-tone", "bad");
  await expect(dot).toHaveAttribute("aria-label", "النموذج: تعذر تحميل النموذج");
  await dot.hover();
  await expect(page.getByTestId("model-tooltip")).toContainText(FAILED);
  await expect(page.locator('[data-banner="model"]')).toContainText("تعذر تحميل النموذج");
});

testWa("ai settings: when the model was loaded and last kept alive, and the keep_loaded switch", async ({ page, api, wa }) => {
  loggedIn(api);
  wa.aiStatus = {
    ...wa.aiStatus,
    ollama: { ...(wa.aiStatus.ollama as Record<string, unknown>), keep_loaded: true, loading: false, message_ar: LOADED },
    keeper: {
      running: true,
      keep_loaded: true,
      loading: false,
      model: "crm-assistant",
      warmed_at: "2026-10-04T03:33:10Z",
      last_ping_at: "2026-10-04T03:43:10Z",
      load_seconds: 6.4,
      error: null,
      error_ar: null,
      keep_alive: "1h",
      ping_seconds: 600,
    },
  };
  await gotoReady(page, "/settings/ai");
  const status = page.getByTestId("ai-status");
  await expect(status).toContainText(LOADED);
  await expect(status.getByTestId("ai-warmed-at")).toContainText("06:33"); // Riyadh time
  await expect(status.getByTestId("ai-last-ping-at")).toContainText("06:43");

  const form = page.getByTestId("settings-ai");
  const keep = form.getByRole("switch", { name: "إبقاء النموذج محمّلًا على كرت الشاشة" });
  await expect(keep).toBeChecked(); // missing in the stored setting: the default (on)
  await keep.click();
  await form.getByRole("button", { name: "حفظ" }).click();
  await expect(form.getByText("تم الحفظ")).toBeVisible();
  await expect
    .poll(() => (lastCall(api, "PUT", "/api/settings/ai")?.body as { value: Record<string, unknown> } | undefined)?.value.keep_loaded)
    .toBe(false);
});
