import { ar } from "@/lib/i18n/ar";

export type SettingsTabKey = keyof typeof ar.settings.tabs;
export type PlaceholderKey = keyof typeof ar.settings.placeholders;

export interface SettingsTab {
  key: SettingsTabKey;
  /** Path segment under /settings/ */
  path: string;
  label: string;
}

/** Settings sections in sidebar order (SPEC 9 item 12). Paths are stable: other screens link to them. */
export const SETTINGS_TABS: readonly SettingsTab[] = [
  { key: "general", path: "general", label: ar.settings.tabs.general },
  { key: "whatsapp", path: "whatsapp", label: ar.settings.tabs.whatsapp },
  { key: "sending", path: "sending", label: ar.settings.tabs.sending },
  { key: "users", path: "users", label: ar.settings.tabs.users },
  { key: "pipelines", path: "pipelines", label: ar.settings.tabs.pipelines },
  { key: "fields", path: "fields", label: ar.settings.tabs.fields },
  { key: "tags", path: "tags", label: ar.settings.tabs.tags },
  { key: "blocklist", path: "blocklist", label: ar.settings.tabs.blocklist },
  { key: "ai", path: "ai", label: ar.settings.tabs.ai },
  { key: "backup", path: "backup", label: ar.settings.tabs.backup },
  { key: "importExport", path: "import-export", label: ar.settings.tabs.importExport },
  { key: "email", path: "email", label: ar.settings.tabs.email },
  { key: "api", path: "api", label: ar.settings.tabs.api },
  { key: "audit", path: "audit", label: ar.settings.tabs.audit },
];

/** Sections without a screen yet render a placeholder; looked up by path segment. */
export function placeholderFor(path: string | undefined): PlaceholderKey | null {
  const tab = SETTINGS_TABS.find((t) => t.path === path);
  if (!tab) return null;
  return tab.key in ar.settings.placeholders ? (tab.key as PlaceholderKey) : null;
}
