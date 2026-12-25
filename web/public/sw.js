// Service worker of AI Sales CRM (registered by src/lib/pwa.ts in production builds only).
//  - App shell: index.html, the hashed /assets/* it references, theme-init.js, icons and the bundled fonts are
//    cached so the window opens (and shows "الخادم لا يستجيب" instead of a browser error) while the API is down.
//  - /api/*, /health, /docs, /openapi.json and /internal/* are never touched: the browser fetches them directly
//    (network only, nothing cached, cookies and live data untouched). The WebSocket is not affected either.
//  - Page loads: network first (a new build is picked up at once), the cached shell when offline.
//  - /assets/*, /fonts/*, /icons/*: cache first (file names are content-hashed or fixed).

const CACHE = "salesai-shell-v1";
const FONTS = [
  "ibm-plex-sans-arabic-400-arabic",
  "ibm-plex-sans-arabic-400-latin",
  "ibm-plex-sans-arabic-500-arabic",
  "ibm-plex-sans-arabic-500-latin",
  "ibm-plex-sans-arabic-600-arabic",
  "ibm-plex-sans-arabic-600-latin",
  "ibm-plex-sans-arabic-700-arabic",
  "ibm-plex-sans-arabic-700-latin",
  "noto-sans-arabic-arabic",
  "noto-sans-arabic-latin",
].map((name) => `/fonts/${name}.woff2`);
const STATIC = ["/", "/theme-init.js", "/favicon.svg", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", ...FONTS];
const NETWORK_ONLY = /^\/(api|internal|docs|redoc)(\/|$)|^\/(health|openapi\.json)$/;

/** /assets/… files referenced by index.html (script, modulepreload, stylesheet). */
function assetsOf(html) {
  const out = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) out.add(m[1]);
  return [...out];
}

/** Cache index.html and its assets; drop cached assets an older build referenced. */
async function refreshShell(cache, response) {
  const html = await response.clone().text();
  const assets = assetsOf(html);
  await cache.put("/", response.clone());
  await Promise.all(
    assets.map(async (url) => {
      if (await cache.match(url)) return;
      try {
        const r = await fetch(url, { credentials: "same-origin" });
        if (r.ok) await cache.put(url, r);
      } catch {
        /* offline: fetched on first use */
      }
    }),
  );
  if (!assets.length) return;
  const keep = new Set(assets);
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/assets/") && !keep.has(path)) await cache.delete(req);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        STATIC.map(async (url) => {
          try {
            const r = await fetch(url, { credentials: "same-origin", cache: "no-cache" });
            if (!r.ok) return;
            if (url === "/") await refreshShell(cache, r);
            else await cache.put(url, r);
          } catch {
            /* the server may be starting: cached on first use */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("salesai-") && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

async function networkFirstPage(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && (response.headers.get("content-type") || "").includes("text/html")) {
      void refreshShell(cache, response.clone());
    }
    return response;
  } catch {
    return (await cache.match("/")) || Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) void cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok) void cache.put(request, response.clone());
      return response;
    })
    .catch(() => hit || Response.error());
  return hit || network;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NETWORK_ONLY.test(url.pathname)) return; // the browser fetches it: never cached, never answered here
  if (request.mode === "navigate") {
    event.respondWith(networkFirstPage(request));
    return;
  }
  if (/^\/(assets|fonts|icons)\//.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (["/theme-init.js", "/favicon.svg", "/manifest.webmanifest"].includes(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
