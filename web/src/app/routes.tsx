// Route table. Screens are lazy-loaded (one chunk each).
//
// Later work packages add or replace routes ONLY inside the marked blocks below:
//   ">>> SCREEN ROUTES" … "<<< SCREEN ROUTES"      screens inside the shell (paths relative to "/")
//   ">>> SETTINGS ROUTES" … "<<< SETTINGS ROUTES"  sections under /settings/ (before the placeholder catch-all)
// Keep one entry per line group, alphabetical within a block is not required: keep sidebar order.
// A page module default-exports its component; wrap the import with `page(...)`.

import type { ComponentType } from "react";
import { Navigate, type RouteObject } from "react-router";

import { loginLoader, protectedLoader, setupLoader } from "@/app/guards";
import { RouteError } from "@/app/RouteError";
import { AppShell } from "@/components/AppShell";
import { SplashScreen } from "@/components/SplashScreen";
import NotFoundPage from "@/features/system/pages/NotFoundPage";

/** Lazy route module: `lazy: page(() => import("@/features/x/pages/XPage"))`. */
const page = (load: () => Promise<{ default: ComponentType }>) => async () => ({ Component: (await load()).default });

export const routes: RouteObject[] = [
  {
    id: "root",
    errorElement: <RouteError />,
    hydrateFallbackElement: <SplashScreen />,
    children: [
      { path: "/login", loader: loginLoader, lazy: page(() => import("@/features/auth/pages/LoginPage")) },
      { path: "/setup", loader: setupLoader, lazy: page(() => import("@/features/auth/pages/SetupPage")) },
      {
        id: "app",
        path: "/",
        loader: protectedLoader,
        element: <AppShell />,
        hydrateFallbackElement: <SplashScreen />,
        children: [
          {
            // Errors of a screen render inside the shell, so the sidebar and top bar keep working.
            errorElement: <RouteError inShell />,
            children: [
              // >>> SCREEN ROUTES (later packages edit inside this block) >>>
              // >>> CRM screens (today, companies, contacts, deals, tasks) >>>
              { index: true, lazy: page(() => import("@/features/today/pages/TodayPage")) },
              { path: "companies", lazy: page(() => import("@/features/companies/pages/CompaniesPage")) },
              { path: "companies/duplicates", lazy: page(() => import("@/features/companies/pages/DuplicatesPage")) },
              { path: "companies/:id", lazy: page(() => import("@/features/companies/pages/CompanyPage")) },
              { path: "contacts", lazy: page(() => import("@/features/contacts/pages/ContactsPage")) },
              { path: "deals", lazy: page(() => import("@/features/deals/pages/DealsPage")) },
              { path: "deals/:id", lazy: page(() => import("@/features/deals/pages/DealPage")) },
              { path: "tasks", lazy: page(() => import("@/features/tasks/pages/TasksPage")) },
              // <<< CRM screens <<<
              // >>> WhatsApp, campaigns, AI screens (inbox, campaigns, sequences, templates, reports, memory) >>>
              { path: "inbox", lazy: page(() => import("@/features/inbox/pages/InboxPage")) },
              { path: "inbox/:id", lazy: page(() => import("@/features/inbox/pages/InboxPage")) },
              { path: "campaigns", lazy: page(() => import("@/features/campaigns/pages/CampaignsPage")) },
              { path: "campaigns/new", lazy: page(() => import("@/features/campaigns/pages/CampaignWizardPage")) },
              { path: "campaigns/:id/wizard", lazy: page(() => import("@/features/campaigns/pages/CampaignWizardPage")) },
              { path: "campaigns/:id", lazy: page(() => import("@/features/campaigns/pages/CampaignMonitorPage")) },
              { path: "sequences", lazy: page(() => import("@/features/sequences/pages/SequencesPage")) },
              { path: "sequences/new", lazy: page(() => import("@/features/sequences/pages/SequenceBuilderPage")) },
              { path: "sequences/:id", lazy: page(() => import("@/features/sequences/pages/SequenceBuilderPage")) },
              { path: "templates", lazy: page(() => import("@/features/templates/pages/TemplatesPage")) },
              { path: "templates/new", lazy: page(() => import("@/features/templates/pages/TemplateEditorPage")) },
              { path: "templates/:id", lazy: page(() => import("@/features/templates/pages/TemplateEditorPage")) },
              { path: "reports", lazy: page(() => import("@/features/reports/pages/ReportsPage")) },
              { path: "memory", lazy: page(() => import("@/features/memory/pages/MemoryPage")) },
              { path: "memory/:id", lazy: page(() => import("@/features/memory/pages/MemoryPage")) },
              // <<< screens <<<
              // <<< SCREEN ROUTES <<<
              {
                path: "settings",
                lazy: page(() => import("@/features/settings/pages/SettingsLayout")),
                children: [
                  { index: true, element: <Navigate to="general" replace /> },
                  // >>> SETTINGS ROUTES (later packages edit inside this block) >>>
                  { path: "general", lazy: page(() => import("@/features/settings/pages/GeneralSettingsPage")) },
                  { path: "sending", lazy: page(() => import("@/features/settings/pages/SendingSettingsPage")) },
                  { path: "users", lazy: page(() => import("@/features/users/pages/UsersSettingsPage")) },
                  { path: "ai", lazy: page(() => import("@/features/settings/pages/AiSettingsPage")) },
                  // >>> settings (pipelines, fields, tags, backup, import-export, audit) >>>
                  { path: "pipelines", lazy: page(() => import("@/features/settings/pipelines/PipelinesSettingsPage")) },
                  { path: "fields", lazy: page(() => import("@/features/settings/fields/FieldsSettingsPage")) },
                  { path: "tags", lazy: page(() => import("@/features/settings/tags/TagsSettingsPage")) },
                  { path: "backup", lazy: page(() => import("@/features/settings/backup/BackupSettingsPage")) },
                  { path: "import-export", lazy: page(() => import("@/features/settings/import-export/ImportExportPage")) },
                  { path: "audit", lazy: page(() => import("@/features/settings/audit/AuditLogPage")) },
                  // <<< settings <<<
                  // >>> settings (whatsapp, blocklist; the ai page above is extended in place) >>>
                  { path: "whatsapp", lazy: page(() => import("@/features/settings/whatsapp/WhatsappSettingsPage")) },
                  { path: "blocklist", lazy: page(() => import("@/features/settings/blocklist/BlocklistSettingsPage")) },
                  // <<< settings <<<
                  // >>> Settings (e-mail, API tokens and webhooks) >>>
                  { path: "email", lazy: page(() => import("@/features/email/EmailSettingsPage")) },
                  { path: "api", lazy: page(() => import("@/features/integrations/ApiSettingsPage")) },
                  // <<< Settings <<<
                  // <<< SETTINGS ROUTES <<<
                  // Sections not built yet (whatsapp, pipelines, fields, tags, blocklist, backup, import-export,
                  // audit) and unknown sections (→ 404).
                  { path: ":section", lazy: page(() => import("@/features/settings/pages/SettingsPlaceholderPage")) },
                ],
              },
              { path: "*", element: <NotFoundPage /> },
            ],
          },
        ],
      },
    ],
  },
];
