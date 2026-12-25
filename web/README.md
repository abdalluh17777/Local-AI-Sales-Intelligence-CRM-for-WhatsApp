# AI Sales CRM — web UI

React 19 + TypeScript (strict) + Vite 8, Tailwind CSS v4, shadcn/ui (Radix, RTL), TanStack Query v5 / Table v8,
react-router v7 (data router), react-hook-form + zod, lucide-react, sonner, cmdk. Arabic, right-to-left, Western
digits for data. `docs/DESIGN.md` is the UI contract; this file explains how the code is organised.

The production build (`dist/`) is served by the API at `http://127.0.0.1:8820`. In development Vite runs on
`http://127.0.0.1:5173` and proxies `/api` (including the `/api/ws` WebSocket) and `/health` to the API.

## Scripts
Run every command in a PowerShell window after `. .\scripts\env.ps1` (npm cache, Playwright browsers
and TEMP stay inside the project).

| Command | What it does |
|---|---|
| `npm install` | Dependencies into `web\node_modules` (cache `cache\npm`) |
| `npm run dev` | Vite dev server on 5173 with the API proxy |
| `npm run build` | Production build into `web\dist` |
| `npm run preview` | Serves `dist` on 4173 (used by the smoke tests) |
| `npm run typecheck` | `tsc -b` (app, config and tests) |
| `npm run lint` | ESLint (typescript-eslint type-checked rules, react-hooks, react-refresh), zero warnings allowed |
| `npm run test:e2e` | Builds, then runs the Playwright smoke tests against `vite preview` with a mocked API |
| `npm run test:e2e:react-dev` | The same tests on React's development build (`dist-react-dev`, port 4174): React warnings — duplicate sibling keys, invalid nesting, update loops — are console errors there and fail the test (the production build hides them). `REACT_DEV` in `e2e/fixtures.ts` marks the run (StrictMode mounts twice). Part of `scripts\verify.ps1` |
| `npm run check` | typecheck + lint + e2e |
| `npm run gen:api` | Regenerates `src/lib/api/types.gen.ts` from `api\openapi.json` or `http://127.0.0.1:8820/openapi.json` |
| `npm run fonts` | Re-downloads the bundled woff2 fonts into `public\fonts` (only needed to change weights) |

First time only: `npx playwright install chromium` (goes to `cache\ms-playwright`; the API's Python
Playwright uses the same revision and folder). `$env:PW_CHANNEL = "msedge"` runs the smoke tests on the installed Edge
instead, without any download.

E2E timing rules (enforced by ESLint in `e2e/*.spec.ts`): open or reload a signed-in screen only with
`gotoReady(page, path)` / `reloadReady(page)` from the fixtures. They wait for the shell root
(`data-testid="app-shell"`) to report `data-ready="true"`, which happens once `/api/auth/me` and the first
`/api/health` answer are in. Use `gotoPublic` / `reloadPublic` for login, setup and signed-out redirects;
`signIn(page, api)` waits for the shell unless you pass `{ ready: false }`. `waitForTimeout` is not allowed: poll the
mock's call log (`expect.poll(() => api.callsTo(...))`) or wait for an event or a dnd-kit live-region announcement.
The mocks record each call before they answer it. To hold a pending state, a mock answers through a `gate()` that
the test releases (`e2e/wa-mock/core.ts`). The config uses up to 4 workers, a 15 s expect timeout, a 60 s test
timeout and no retries.

CRM screens: `e2e/crm-*.spec.ts` import `./crm-fixtures`, which layers an in-memory CRM (`e2e/crm-mock/*`,
seed in `state.ts`) over the base fake API with a second `page.route`; the `crm` fixture is that state. To run a suite
beside another one without sharing port 4173 or `dist`: `$env:PW_PORT="4183"; $env:PW_DIST="<folder>"`, build with
`node node_modules/vite/bin/vite.js build --outDir $env:PW_DIST --emptyOutDir`, then
`npx playwright test -c e2e/wp6b.config.ts`. Shared CRM building blocks live in `src/features/shared-crm`.

## Folder conventions
```
src/
  app/            App.tsx, providers.tsx, router.tsx, routes.tsx (route table), guards.ts (auth loaders),
                  query-client.ts, nav.ts (the 12 screens, sidebar order, g-shortcuts), RouteError.tsx
  components/     shared building blocks: AppShell, Sidebar, TopBar, Banner, PageHeader, EmptyState, ErrorState,
                  StatusDot/StatusChip, ClassBadge, KpiTile, DataTableShell, ConfirmDialog, Kbd, Ltr, TagInput,
                  ErrorBoundary, ThemeToggle, ShortcutsDialog, ServerDown, PlaceholderScreen, SavedChip
  components/ui/  shadcn/ui primitives (generated with `"rtl": true`, then adapted: logical sides, 2 px focus ring,
                  Arabic close labels, flat cards). Add more with `npx shadcn@latest add <name>` and re-check them.
  features/<domain>/
    api.ts        TanStack Query hooks and query keys for that domain (the only place that calls `api.*`)
    components/   components used by that domain
    pages/        one default-exported component per route (lazy-loaded)
  lib/
    api/          client.ts (fetch wrapper, ApiError), contract.ts (hand-written shapes), types.gen.ts (generated)
    i18n/ar.ts    every visible string
    format.ts     numbers and dates: ar-SA with Latin digits, Gregorian, Asia/Riyadh
    live/         WebSocket client, LiveProvider, useLiveEvents / useLiveStatus
    shortcuts/    global and page keyboard shortcuts
    hooks.ts, storage.ts (safe localStorage), theme.ts + ThemeProvider.tsx, text.ts, status.ts, utils.ts (cn)
  styles/         globals.css (tokens, Tailwind theme), fonts.css (@font-face for public/fonts)
e2e/              Playwright smoke tests; fixtures.ts holds the in-browser fake API
```
Domains present now: `auth`, `shifts`, `users`, `settings`, `health`, `notifications`, `search`, `today`, `system`,
`inbox`, `companies`, `contacts`, `deals`, `campaigns`, `sequences`, `templates`, `tasks`, `reports`, `memory`, and the
domains `voice` (voice memo dialog), `email` (e-mail dialog, الإعدادات › البريد) and `integrations`
(الإعدادات › الواجهة البرمجية: API tokens, outbound webhooks, website intake documentation).

## Voice, e-mail and integrations
- Suspected opt-out: conversations carry `needs_attention`; the list shows a red «يحتاج انتباه» badge and
  a filter chip (`intent=suspected_opt_out`); the thread shows `HoldBanner` (confirm → `POST …/opt-out {confirm}`,
  not an opt-out → `POST …/release-hold {resume}`).
- Phones in Arabic text: `<Phone>`, `<TextWithPhones>` and `<NameOrPhone>` (`components/PhoneText.tsx`, regex in
  `lib/phone.ts`) put every number in `<bdi dir="ltr">` (notifications, toasts, list titles).
- Sidebar badges: `features/today/badges.ts` (`GET /api/today/badges`, 30 s poll + live events; 404 → none).
- PWA: `public/manifest.webmanifest`, icons in `public/icons` (`node scripts/gen-icons.mjs` renders them with
  Playwright's Chromium), `public/sw.js` (app shell and fonts cached; `/api`, `/health`, `/docs` never touched),
  registered by `lib/pwa.ts` in production builds only; «تثبيت التطبيق» in الإعدادات › عام; offline banner.
- Tests: `e2e/*-extras.spec.ts` use `./ext-fixtures` (`testBase` / `testCrm` / `testWa`): the integrations mock
  (`e2e/ext-mock`) on top of the base, CRM or WhatsApp mock. The suites block service workers
  (`serviceWorkers: "block"` in `playwright.config.ts`); `pwa.spec.ts` allows them. Visual snapshots live next to
  their spec (`*-snapshots/`); refresh them with `--update-snapshots` after an intended UI change.

## Cross-cutting rules
- **AI offer policy**: `features/shared-wa/aiPolicy.ts` mirrors `api/app/ai/policy.py` (an API test compares
  the sets). `useAiGate(text, flags)` (`features/shared-wa/useAiGate.ts`) + `AiGateNotice` (`AiCard.tsx`): a soft
  flag keeps «استخدام» disabled until the text is edited in «تعديل» (then «استخدام النص المعدّل» sends it as
  `edited`); a hard flag shows «حُجب هذا النص…» with no use and no edit. Used by the inbox reply cards and memory
  answers (`AiPanel.tsx`), the template variants (`AiTools.tsx`: hard-flagged variants are held back with a note),
  the company AI panel (opening / reply suggestions, «اعتماد النص المعدّل») and the e-mail dialog (a held draft is
  not filled; a soft-flagged draft is sent only once its body was edited).
- **«طلب من الموقع»**: `features/companies/components/IntakeRequestsCard.tsx` on the company page reads
  `research_json._intake_pending`; «دمج» opens a dialog (a contact of the company or a new contact) → `POST
  /api/companies/{id}/intake/merge`, «تجاهل» → `…/intake/dismiss`.
- **Token scopes**: الإعدادات › الواجهة البرمجية creates «استقبال طلبات الموقع» tokens by default; «قراءة
  وكتابة» shows a warning and needs a confirmation checkbox (`confirm_write: true`); write tokens show a warning chip.
- **Webhooks**: a loopback / private URL shows a warning in the dialog and «عنوان محلي» on the row
  (`WebhookOut.is_local`); a link-local / metadata address needs «السماح بهذا العنوان رغم ذلك» (`allow_private`).
- **Last contact**: `lastContactAt()` reads `CompanyOut.last_contact_at`; the research table skips «_» keys.
- **Campaign reasons**: `ai_hook_dropped` names its flags in the review grid.
- **Tests**: `e2e/regressions.spec.ts`; the smoke walk is one test per screen.

## Adding a screen or a settings section (later packages)
1. Create `src/features/<domain>/pages/<Name>Page.tsx` with a default export. Start it with `<PageHeader title=…
   description=… actions=… />`; put strings in `src/lib/i18n/ar.ts`.
2. Edit `src/app/routes.tsx` **only inside the marked blocks**:
   - `>>> SCREEN ROUTES … <<< SCREEN ROUTES` for screens in the shell, e.g.
     `{ path: "companies", lazy: page(() => import("@/features/companies/pages/CompaniesPage")) }`
   - `>>> SETTINGS ROUTES … <<< SETTINGS ROUTES` for `/settings/<section>`; a specific route there replaces the
     placeholder that `/settings/:section` shows for it. Section paths are fixed in `features/settings/tabs.ts`.
3. Sidebar items, the `g` shortcuts and the palette's "go to" actions come from `src/app/nav.ts`; a new top-level screen
   needs an entry there (DESIGN.md lists the twelve).
4. Data: add hooks to `src/features/<domain>/api.ts`; never call `fetch` from components.

## API client and errors
- `api.get/post/put/patch/delete` (`src/lib/api/client.ts`): same-origin, `credentials: "include"`, JSON in/out.
- Every failure is an `ApiError { status, code, message_ar, detail }`, built from the API's
  `{"error": {"code", "message_ar", "detail"}}` body (FastAPI `{"detail": …}` bodies are mapped to Arabic too).
  Network failure → `status 0`, `code "network_error"`, `message_ar "تعذر الاتصال بالخادم"`.
- Show errors with `errorMessage(err)` (Arabic). The query cache toasts failures of background refetches and every
  failed mutation; pass `meta: { silent: true }` when the screen shows the error itself (forms do).
- 401 anywhere except `/login` and `/setup`: the session is forgotten, the user goes to `/login?next=<path>`, and the
  cache is cleared. Route guards (`app/guards.ts`) send first-run installs (`needs_bootstrap`) to `/setup`.
- Lists come as `{items, total, page, page_size}`; `listItems(data)` also accepts a bare array.
- Types: `contract.ts` is hand-written; `types.gen.ts` is generated from `api/openapi.json` by
  `npm run gen:api` (prefer `components["schemas"][...]` in new code). `contract-check.ts` makes `npm run typecheck`
  fail when the generated schema drifts from the hand-written shapes. Record ids are strings.
- If the API does not answer at start-up, the full-page "الخادم لا يستجيب" card polls `/api/health` and resumes.

## Live events
`LiveProvider` (inside the shell) keeps one WebSocket to `/api/ws` (cookie auth) and reconnects with exponential
backoff and jitter (1 s → 30 s), immediately when the browser comes back online, and refetches active queries after a
reconnect. Close code 4401 (no valid session) is treated as a 401; 4403 (foreign Origin) stops the channel. The
server's `hello` and `ping` messages are swallowed.

```tsx
import { useLiveEvents, useLiveStatus } from "@/lib/live/hooks";

useLiveEvents<{ conversation_id: number }>("message.inbound", (payload, event) => {
  queryClient.invalidateQueries({ queryKey: ["conversations"] });
});
const status = useLiveStatus(); // "open" | "connecting" | "reconnecting" | "idle"
```
Messages are `{type, payload, at}`; `"*"` subscribes to every type. App-wide reactions live in
`components/LiveBridge.tsx`: `notification` → sonner toast + bell count; `shift.*` → refetch the shift;
`settings.updated` → refetch settings. The API also publishes `company.*` and `contact.*` for later screens.

## Keyboard
Global (`lib/shortcuts/useGlobalShortcuts.ts`): `Ctrl+K` palette · `Ctrl+/` or `?` shortcuts sheet · `/` focuses the
element marked `data-page-search` · `[` sidebar · `g` then `t i c p d m k` → اليوم، الوارد، الشركات، جهات الاتصال،
الصفقات، الحملات، المهام · `n` dispatches "new record" to the page (`useNewRecordShortcut`). Pages add single keys with
`useShortcut("KeyA", handler)`; keys match the physical key (`KeyboardEvent.code`), so they work on the Arabic layout,
and they are ignored while typing or while a dialog/menu is open.

## Design tokens
CSS custom properties in `src/styles/globals.css` (light on `:root`, dark on `[data-theme="dark"]` and on
`[data-theme="auto"]` under `prefers-color-scheme: dark`). The theme choice (النظام / فاتح / داكن) is stored in
localStorage `salesai.theme` and applied before first paint by `public/theme-init.js`.

| Token | Use | Tailwind class |
|---|---|---|
| `--bg`, `--surface`, `--surface-2` | page, cards, subtle fills | `bg-bg`, `bg-surface` / `bg-card`, `bg-surface-2` |
| `--border`, `--input` | hairlines, field borders | `border` (default), `border-input` |
| `--text`, `--text-2`, `--text-3` | text, muted, faint | `text-foreground`, `text-muted-foreground`, `text-faint` |
| `--accent`, `--accent-ink`, `--accent-soft` | brand emerald `#136b4e` from memar.example | `bg-primary`/`text-primary-foreground`, `text-brand`, `bg-brand-soft` |
| `--ok` `--info` `--warn` `--bad` | sent/delivered, read, waiting, failed/opt-out | `text-ok bg-ok-soft`, `text-info bg-info-soft`, `text-warn bg-warn-soft`, `text-bad bg-bad-soft` |

Note: in Tailwind classes `accent` is shadcn's neutral hover surface (`bg-accent` = `--surface-2`), not the brand
colour; the brand colour is `primary` / `brand`. Aliases also exist: `--text-muted`,
`--accent-foreground`, `--danger`.

Radius 12 px (`rounded-md/lg/xl`), 8 px for chips and badges (`rounded-sm`). Type scale: `text-meta` 12,
`text-sm` 14, `text-body` 15, `text-title` 17, `text-section` 20, `text-page` 24, `text-kpi` 28. Use `tabular` for
numbers outside tables, `<Ltr>` for phones, e-mails, URLs and IDs, and `dir="auto"` for user-written text. Fonts: IBM
Plex Sans Arabic 400/500/600/700 and Noto Sans Arabic 400/600 (fallback), woff2 in `public/fonts`, Arabic and Latin
subsets; nothing is loaded from a CDN.
