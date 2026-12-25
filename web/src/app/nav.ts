import {
  BookOpen,
  Building,
  CalendarCheck,
  ChartColumn,
  Contact,
  FileText,
  Handshake,
  Inbox,
  ListOrdered,
  ListTodo,
  Megaphone,
  Settings,
  type LucideIcon,
} from "lucide-react";

import { ar } from "@/lib/i18n/ar";

export type NavKey =
  | "today"
  | "inbox"
  | "companies"
  | "contacts"
  | "deals"
  | "campaigns"
  | "sequences"
  | "templates"
  | "tasks"
  | "reports"
  | "memory"
  | "settings";

export interface NavItem {
  key: NavKey;
  label: string;
  to: string;
  icon: LucideIcon;
  /** Sidebar group (hairline between groups, SPEC order). Settings sits in the footer. */
  group: 0 | 1 | 2 | 3 | 4;
  /** `g` then this physical key navigates here (DESIGN.md 7). */
  goKey?: string;
  /** Exact match for the active state (only "/"). */
  end?: boolean;
}

/** The 12 screens, in sidebar order (DESIGN.md 2). */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: "today", label: ar.nav.today, to: "/", icon: CalendarCheck, group: 0, goKey: "KeyT", end: true },
  { key: "inbox", label: ar.nav.inbox, to: "/inbox", icon: Inbox, group: 0, goKey: "KeyI" },
  { key: "companies", label: ar.nav.companies, to: "/companies", icon: Building, group: 1, goKey: "KeyC" },
  { key: "contacts", label: ar.nav.contacts, to: "/contacts", icon: Contact, group: 1, goKey: "KeyP" },
  { key: "deals", label: ar.nav.deals, to: "/deals", icon: Handshake, group: 1, goKey: "KeyD" },
  { key: "campaigns", label: ar.nav.campaigns, to: "/campaigns", icon: Megaphone, group: 2, goKey: "KeyM" },
  { key: "sequences", label: ar.nav.sequences, to: "/sequences", icon: ListOrdered, group: 2 },
  { key: "templates", label: ar.nav.templates, to: "/templates", icon: FileText, group: 2 },
  { key: "tasks", label: ar.nav.tasks, to: "/tasks", icon: ListTodo, group: 3, goKey: "KeyK" },
  { key: "reports", label: ar.nav.reports, to: "/reports", icon: ChartColumn, group: 3 },
  { key: "memory", label: ar.nav.memory, to: "/memory", icon: BookOpen, group: 3 },
  { key: "settings", label: ar.nav.settings, to: "/settings", icon: Settings, group: 4 },
];

export const GO_TARGETS: Record<string, string> = Object.fromEntries(
  NAV_ITEMS.filter((i) => i.goKey).map((i) => [i.goKey as string, i.to]),
);

/** Physical key → the letter printed on a US keyboard, for the shortcuts sheet. */
export const keyLetter = (code: string) => code.replace(/^Key/, "").toLowerCase();
