# AI Sales CRM — UI design specification

The web app (`web/`, React 19 + TypeScript + Vite, Tailwind CSS v4, shadcn/ui on Radix, TanStack Query/Table) is
built to `web/dist` and served by the API at `http://127.0.0.1:8820`, opened by `START_CRM.bat` as a Chrome/Edge
`--app` window. The user is a sales operator on shift, alone at a Windows PC, working in Arabic for hours at a
time: the UI is a calm, dense, fast work tool, not a marketing page. Everything works offline (fonts and icons
are bundled); only WhatsApp itself uses the internet. Technical identifiers (routes, components, tokens) are
English; every visible string is Arabic (MSA), kept in `web/src/lib/i18n/ar.ts`.

## 1. Principles
- **RTL first.** `<html lang="ar" dir="rtl">`. Logical CSS only (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start`, `end`,
  `inset-inline-*`); never `left`/`right`. Directional icons (chevrons, arrows, "back", send) mirror; others
  (check, clock, play, phone) do not.
- **Mixed text stays readable.** Phone numbers, e-mails, URLs, `{{ placeholders }}` and IDs render in
  `<bdi dir="ltr">`; user and message text uses `dir="auto"` so an English reply lays out left-to-right.
- **Western digits in data** (tables, KPIs, phones, dates, money, counters): format with `ar-SA-u-nu-latn`
  (`Intl.NumberFormat`, `Intl.DateTimeFormat` with `calendar: "gregory"`, `timeZone: "Asia/Riyadh"`). Arabic-Indic
  digits are allowed only inside prose the user typed (notes, memory documents, message bodies).
- **AI proposes, the operator decides.** Every model output is a visibly distinct card (spark icon, accent-soft
  surface) with explicit actions (استخدام، تعديل، رفض). Nothing is applied or sent without a click.
- **Status is never colour alone:** every status has an icon and a label as well.
- **Keyboard first** on اليوم and الوارد; everything else is fully usable with the mouse.

## 2. Shell
The diagram is drawn with English labels (Arabic inside a code block reorders unpredictably); the sidebar is on
the **right**, the reading start side.

```
┌────────────────────────────────────────────────────────────────────┬─────────────────────┐
│ [User v] [Shift: Operator 02:14] (bell 3) (o)AI (o)WA-1 (o)WA-2    │ AI Sales CRM [<<] │
│                         [ Search or run a command...   Ctrl+K ]    │                     │
├────────────────────────────────────────────────────────────────────┤  Today           5  │
│ ! banner (only when needed: model on CPU / WhatsApp disconnected)   │  Inbox          12  │
├────────────────────────────────────────────────────────────────────┤ ─────────────────── │
│                                         Page title       [Action]  │  Companies          │
│                                         one-line description       │  Contacts           │
│                                                                    │  Deals              │
│   content: grids full width, forms and detail pages max 1200 px    │ ─────────────────── │
│                                                                    │  Campaigns       1  │
│                                                                    │  Sequences          │
│                                                                    │  Templates          │
│                                                                    │ ─────────────────── │
│                                                                    │  Tasks & calendar   │
│                                                                    │  Reports            │
│                                                                    │  Memory & knowledge │
│                                                                    │ ─────────────────── │
│   [bulk-action bar slides up here when grid rows are selected]     │  Settings   v0.1.0  │
└────────────────────────────────────────────────────────────────────┴─────────────────────┘
```

| Label | Arabic | Route | Badge |
|---|---|---|---|
| Today | اليوم | `/` | items needing action now |
| Inbox | صندوق الوارد | `/inbox` | unread conversations |
| Companies | الشركات | `/companies` | — |
| Contacts | جهات الاتصال | `/contacts` | — |
| Deals | الصفقات | `/deals` | — |
| Campaigns | الحملات | `/campaigns` | running campaigns |
| Sequences | التسلسلات | `/sequences` | — |
| Templates | القوالب | `/templates` | — |
| Tasks & calendar | المهام والتقويم | `/tasks` | overdue tasks |
| Reports | التقارير | `/reports` | — |
| Memory & knowledge | الذاكرة والمعرفة | `/memory` | documents due for re-verification |
| Settings | الإعدادات | `/settings/*` | — |

- **Sidebar** (`<nav aria-label="القائمة الرئيسية">`): 248 px, collapsible to a 64 px icon rail (`[` key, state in
  localStorage); below 1024 px an off-canvas drawer sliding in from the right, closed by Esc or a click outside.
  Groups separated by a hairline, in the SPEC order. The active item has an accent bar on its start edge.
- **Top bar** (56 px, `<header>`): the search trigger in the middle; the status cluster at the end (left):
  WhatsApp dots, model dot, bell, shift badge, user menu.
  - **WhatsApp dot** per account (`WA-1`…): green connected, amber connecting or waiting for QR, red
    disconnected / logged out, grey disabled. Tooltip: label, number (LTR), state, sends today / daily cap.
    Click → Settings › حسابات واتساب.
  - **Model dot**: green "النموذج جاهز على المعالج الرسومي" (loaded, 100 % VRAM); grey "غير محمّل" (normal after
    30 min idle, loads on first use); red "Ollama لا يستجيب" or "النموذج يعمل على المعالج المركزي" (GPU-only
    policy) — red also raises the banner. Click → Settings › الذكاء الاصطناعي.
  - **Shift badge**: `وردية: <name> · hh:mm` elapsed; no shift → an outlined "ابدأ وردية" button. Click opens
    the shift panel (start/end shift, handover note, AI digest).
  - **User menu**: theme (النظام / فاتح / داكن), keyboard shortcuts, sign out.
- **Banner** (under the top bar, full width, red-soft): one line and one action, e.g. "واتساب WA-1 غير متصل —
  الحملة «…» متوقفة مؤقتاً" [إعادة الربط]. At most one banner; the most severe wins.

## 3. Command palette (Ctrl+K)
A 640 px dialog at 15 % from the top (`cmdk`). Groups, in order: الإجراءات (new company, new contact, new task,
start/end shift, new campaign, go to any screen, toggle theme), الشركات, جهات الاتصال, الرسائل (FTS snippet with
the match highlighted). Search is server-side FTS with Arabic normalisation (alef/ya/ta marbuta, diacritics,
Arabic-Indic digits, phone numbers in any format). 120 ms debounce; results expected under 150 ms. Empty query
shows recent items. ↑/↓ move, Enter opens, Esc closes.

## 4. Screens (SPEC section 9)
Every page: header (h1, one-line description, primary action at the end), then content. Loading, empty and
error states are designed for each (section 8).
1. **اليوم** — KPI strip (5 tiles: ردود تنتظر، متابعات اليوم، متأخرة، رسائل مجدولة اليوم، معدل الرد 7 أيام; value
   28 px tabular, label 13 px, delta in muted text). Three lanes side by side (stacked below 1024 px):
   ردود تنتظر (intent badge, interest score, last message excerpt, suggested action), متابعات مستحقة (due time,
   drafted follow-up), جديد للتواصل (class badge, fit score, verified-mobile tick). Shift panel as a collapsible
   card at the end. The selected card has a 2 px accent ring.
2. **صندوق الوارد** — three panes (start → end): conversation list 320 px (filters: account, state, intent,
   assigned, unread; search), thread (fluid), side panel 360 px (company and contact cards, deal, tasks, AI
   cards). Unknown numbers have their own lane at the top of the list ("رقم غير معروف"). Below 1280 px the side
   panel becomes a drawer; below 768 px one pane at a time.
3. **الشركات** — grid with saved views as tabs above it, column chooser, filter chips, bulk bar. Detail page:
   header (name, class badge, score, stage, owner, next action) and tabs نظرة عامة، جهات الاتصال، المحادثات،
   الخط الزمني، الصفقات، المهام، الملفات، الذاكرة، سجل التغييرات. Research fields render as cards; المخاطر قبل
   التواصل is an amber-soft card placed first.
4. **جهات الاتصال** — grid; quick-add drawer with a paste box (AI extraction fills the fields, each with a
   confidence chip); channel editor with "تحقق على واتساب" and a result badge; consent status; decision-maker
   toggle.
5. **الصفقات** — Kanban (dnd-kit) per pipeline, column header shows count and SAR total; table view toggle; deal
   page with plan selector, value auto-filled, quote PDF, won/lost dialogs with a required reason.
6. **الحملات** — list with status chips and live counters; 6-step wizard with a step rail at the start side;
   review grid (traffic light, final text, inline edit, exclude); monitor (timeline chart planned vs sent, live
   log, pause/resume/abort, "أرسل التالي الآن"); results by variant.
7. **التسلسلات** — vertical step builder (delay rule, template, stop on reply always on and locked), enrollments
   table with stop reasons.
8. **القوالب** — split editor: body with variable chips and spin/`{% if %}` helpers at the start, live preview
   against a chosen real company at the end; proofread and "توليد بدائل"; per-variant stats.
9. **المهام والتقويم** — list, board and week views (Sunday first); reminders; ICS export.
10. **التقارير** — chart cards; each has a "جدول" toggle and CSV export; reply heatmap hour × weekday.
11. **الذاكرة والمعرفة** — documents by kind in a list | editor layout, version history, "تم التحقق في" date with
    an amber chip after 30 days, and the "اسأل الذاكرة" test box.
12. **الإعدادات** — sub-navigation list at the start, form at the end, one section per SPEC item; saving is per
    section with a "تم الحفظ" chip.

## 5. Components
- **DataGrid** (TanStack Table): sticky header, 40 px rows (32 px compact toggle), sticky first column (name),
  row selection → bulk-action bar at the bottom, inline edit for short fields, virtualised beyond 200 rows,
  sort/filter state in the URL so views are linkable.
- **Badges**: class badge `A1 A2 B C E X` in neutral tones (not the semantic colours, which mean status); status
  chip = icon + label + soft background; traffic light = coloured dot + reason text.
- **AI card**: spark icon, title, body, cited-fact chips (hover shows the memory source), actions
  استخدام / تعديل / رفض; "اعتماد الكل" for record-update suggestions with a per-field checklist and diff.
- **Message bubble**: outbound bubbles on the end side (left), inbound on the start side, as WhatsApp's Arabic
  layout; max-width 72 %; time and ticks in 12 px at the bubble's bottom end. Ticks: one grey tick sent, two
  green ticks delivered, two blue ticks read, red "!" failed (with retry), amber clock queued.
- **Composer**: `textarea dir="auto"` growing to 8 lines; template picker; "تدقيق" (proofread) shows an inline
  diff (insertions green-soft, deletions red-soft struck through) with accept/reject per change; Ctrl+Enter
  proofreads, then sends only after the diff is accepted.
- **Phone input**: accepts any Saudi format (05…, 5…, 9665…, Arabic-Indic digits); on blur shows the E.164 result
  in LTR and the channel kind (جوال / هاتف ثابت / 920); landlines and 920 are never offered for WhatsApp.
- **Dialogs** (Radix): title, body, Cancel (secondary) and Confirm (primary or danger). `window.confirm()` is
  never used. **Drawers** open from the left (the side opposite the sidebar). **Toasts** bottom-left, at most 3.

## 6. Visual system
- **Tokens** (CSS custom properties on `:root`, dark set on `[data-theme=dark]` and under
  `prefers-color-scheme: dark` when the theme is "system"; Tailwind v4 `@theme` maps them):

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#f7f7f8` | `#111113` |
| `--surface` | `#ffffff` | `#18181b` |
| `--surface-2` | `#f1f1f3` | `#232327` |
| `--border` | `#e4e4e7` | `#2e2e33` |
| `--text` / `--text-2` / `--text-3` | `#18181b` / `#52525b` / `#a1a1aa` | `#f4f4f5` / `#a1a1aa` / `#71717a` |
| `--accent` / `--accent-ink` / `--accent-soft` | `#136b4e` / `#ffffff` / `#e8f8f0` | `#7fd3b2` / `#073628` / `#123328` |
| `--ok` (sent, delivered) | `#15803d` | `#4ade80` |
| `--info` (read) | `#1d4ed8` | `#60a5fa` |
| `--warn` (waiting, queued) | `#b45309` | `#fbbf24` |
| `--bad` (failed, opt-out) | `#b91c1c` | `#f87171` |

  Each status colour has a `-soft` background (about 10 % tint). **The accent is emerald**: light `#136b4e` with
  tint `#e8f8f0`; dark `#7fd3b2` with tint `#123328` and ink `#073628`. Contrast: `#136b4e` on `#ffffff` 6.5:1 and white on it
  6.5:1; `#7fd3b2` on `#18181b` 10:1 and `#073628` on it 7.6:1.
- **Status mapping**: messages `queued` warn, `sent`/`delivered` ok, `read`/`played` info, `failed` bad;
  conversations `awaiting_reply` warn, `replied`/`engaged` info, `opted_out` bad, `closed` neutral; recipients
  follow the same rule; traffic light green ok, yellow warn, red bad.
- **Spacing**: 8-pt grid — 8, 16, 24, 32, 48, 64 px (4 px only for icon-to-label gaps). Page padding 24 px (16 px
  under 768 px); card padding 16 px; gaps between cards 16 px.
- **Radius**: 12 px for cards, inputs, buttons, dialogs, bubbles; 8 px for chips and badges; full for dots and
  avatars.
- **Type**: bundled **IBM Plex Sans Arabic** (400, 500, 600, 700; woff2 in `web/src/assets/fonts`), fallback
  bundled **Noto Sans Arabic**, then `"Segoe UI", system-ui, sans-serif`. Sizes: 12 meta, 14 tables and inputs,
  15 body, 17 card titles, 20 section titles, 24 page title, 28 KPI values. Line-height 1.7 for Arabic prose, 1.4
  in tables. `font-variant-numeric: tabular-nums` in tables, KPIs and timers. No letter-spacing on Arabic.
- **Elevation**: borders, not shadows, in light mode; shadows only for popovers, dialogs and drawers.
- **Motion**: 150–200 ms ease-out; none under `prefers-reduced-motion: reduce`.
- **Icons**: `lucide-react`, 20 px, stroke 1.75; icon buttons 36 px with `aria-label` and a tooltip.
- **Theme**: النظام / فاتح / داكن, stored in localStorage, applied to `<html data-theme>` before first paint.

## 7. Keyboard
Single-letter shortcuts match `KeyboardEvent.code` (the physical key), so they work on the Arabic layout; they
are off while focus is in a text field. `Ctrl+/` opens the shortcuts dialog.
- **Global**: `Ctrl+K` palette · `/` focus the page's search · `[` collapse sidebar · `g` then `t` اليوم, `i`
  الوارد, `c` الشركات, `p` جهات الاتصال, `d` الصفقات, `m` الحملات, `k` المهام · `n` new (record of the current
  page) · `Esc` close the top dialog/drawer.
- **اليوم**: `J`/`K` (or ↓/↑) next/previous card · `Tab`/`Shift+Tab` next/previous lane · `Enter` open ·
  `A` approve (accept the card's suggested action) · `S` skip · `Z` snooze (then `1` one hour, `2` tomorrow 09:30,
  `3` next Sunday) · `E` edit the drafted text · `N` add a note.
- **الوارد**: `J`/`K` next/previous conversation · `Enter` or `R` focus the composer · `1` `2` `3` put suggested
  reply 1–3 into the composer · `Ctrl+Enter` proofread and send · `P` proofread only · `T` template picker ·
  `U` mark unread · `L` link the conversation to a company/contact · `Esc` leave the composer.

## 8. States
- **Loading**: skeleton rows/cards after 150 ms (nothing before, to avoid flicker); never a blank page.
- **Empty**: one friendly sentence and the primary action ("لا توجد ردود تنتظر — أحسنت" / "أضف أول شركة").
- **Error**: inline card with the Arabic message from the API and إعادة المحاولة; toasts for background failures.
- **API down**: full-page card "الخادم لا يستجيب" with the log path and a retry that polls `/health`.
- **AI unavailable**: AI cards show "الذكاء الاصطناعي غير متاح الآن" with retry; all manual work continues.
- **WhatsApp disconnected**: banner (section 2); send buttons disabled with a tooltip saying why.

## 9. Accessibility and quality
Landmarks (`nav`, `header`, `main`); `:focus-visible` rings everywhere (2 px accent + 2 px offset); contrast at
least 4.5:1 in both themes; dialogs trap and restore focus; new inbound messages announced through a polite live
region; works at 390 px wide; no layout shift (fixed avatar and badge sizes). Playwright smoke tests open all 12
screens in both themes and at 390 px, take RTL screenshots, and fail on any console error or unhandled rejection.

## 10. Code structure
```
web/src/
  app/              router, providers (QueryClient, theme, shortcuts), shell (sidebar, top bar, banner, palette)
  routes/           one folder per screen (today, inbox, companies, contacts, deals, campaigns, sequences,
                    templates, tasks, reports, memory, settings)
  features/*        domain components and hooks per module (api calls via TanStack Query)
  components/ui/    shadcn/ui components, adapted to logical properties
  lib/api/          generated by openapi-typescript from the API's OpenAPI schema (never hand-written)
  lib/i18n/ar.ts    every visible string; lib/format.ts numbers, dates, phones (Western digits, Asia/Riyadh)
  assets/fonts/     IBM Plex Sans Arabic, Noto Sans Arabic (woff2)
```
