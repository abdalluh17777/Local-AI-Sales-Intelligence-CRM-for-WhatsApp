// Generates the PWA icons in public/icons from the brand mark (public/favicon.svg): 192 and 512 px PNGs ("any",
// rounded square like the favicon) and a 512 px "maskable" PNG (full-bleed square, mark inside the 80 % safe zone).
// Rendered by Playwright's Chromium (no image library needed): `node scripts/gen-icons.mjs` after `. scripts\env.ps1`.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const OUT = fileURLToPath(new URL("../public/icons/", import.meta.url));
const BRAND = "#136b4e";
const MARK =
  '<path d="M10.5 7.5h11a4 4 0 0 1 4 4v6.6a4 4 0 0 1-4 4h-5.3l-4.6 3.9a.7.7 0 0 1-1.1-.6v-3.3a4 4 0 0 1-4-4v-6.6a4 4 0 0 1 4-4z" fill="#fff"/>' +
  `<path d="M11.9 14.9l2.9 2.9 5.4-5.7" fill="none" stroke="${BRAND}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;

const anySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="${BRAND}"/>${MARK}</svg>`;
// Maskable: the platform crops to a circle/squircle of 80 % — keep the mark inside the middle 60 %.
const maskableSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${BRAND}"/><g transform="translate(16 16) scale(0.72) translate(-16 -16)">${MARK}</g></svg>`;

const targets = [
  { file: "icon-192.png", size: 192, svg: anySvg },
  { file: "icon-512.png", size: 512, svg: anySvg },
  { file: "icon-maskable-512.png", size: 512, svg: maskableSvg },
];

await mkdir(OUT, { recursive: true });
await writeFile(new URL("icon.svg", `file:///${OUT.replaceAll("\\", "/")}`), anySvg, "utf8");
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
try {
  for (const t of targets) {
    const page = await browser.newPage({ viewport: { width: t.size, height: t.size }, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">` +
        t.svg.replace("<svg ", `<svg width="${t.size}" height="${t.size}" `) +
        `</body></html>`,
    );
    await page.screenshot({ path: `${OUT}${t.file}`, omitBackground: true, clip: { x: 0, y: 0, width: t.size, height: t.size } });
    await page.close();
    console.log(`gen-icons: wrote public/icons/${t.file}`);
  }
} finally {
  await browser.close();
}
