// Downloads the bundled UI fonts (woff2) into public/fonts so the app never loads fonts from a CDN at runtime.
// Source: the Google Fonts CSS2 API (same files as the official releases, already split by unicode-range).
// Only the "arabic" and "latin" subsets are kept; the @font-face rules live in src/styles/fonts.css.
// Usage: npm run fonts   (run once; the downloaded files are committed with the app)
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../public/fonts/", import.meta.url));
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FAMILIES = [
  { family: "IBM Plex Sans Arabic", slug: "ibm-plex-sans-arabic", weights: [400, 500, 600, 700], variable: false },
  // Noto Sans Arabic is served as one variable file for every weight; 400 and 600 share it.
  { family: "Noto Sans Arabic", slug: "noto-sans-arabic", weights: [400, 600], variable: true },
];
const SUBSETS = ["arabic", "latin"];

async function main() {
  await mkdir(OUT, { recursive: true });
  for (const f of FAMILIES) {
    const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.family)}:wght@${f.weights.join(";")}&display=swap`;
    const css = await (await fetch(url, { headers: { "User-Agent": UA } })).text();
    // Each block: /* subset */ @font-face { ... font-weight: N; src: url(...) ... }
    const blocks = [...css.matchAll(/\/\*\s*([a-z-]+)\s*\*\/\s*@font-face\s*{([^}]*)}/g)];
    const done = new Set();
    for (const [, subset, body] of blocks) {
      if (!SUBSETS.includes(subset)) continue;
      const weight = /font-weight:\s*(\d+)/.exec(body)?.[1];
      const src = /url\((https:[^)]+\.woff2)\)/.exec(body)?.[1];
      if (!weight || !src) continue;
      const name = f.variable ? `${f.slug}-${subset}.woff2` : `${f.slug}-${weight}-${subset}.woff2`;
      if (done.has(name)) continue;
      done.add(name);
      const res = await fetch(src);
      if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await writeFile(OUT + name, buf);
      console.log(`${name}  ${(buf.length / 1024).toFixed(1)} KB`);
    }
  }
}

main().catch((err) => {
  console.error(`fonts: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
