import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { Fragment } from "react";
import { NavLink } from "react-router";

import { NAV_ITEMS, type NavItem, type NavKey } from "@/app/nav";
import { BrandMark } from "@/components/BrandMark";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface SidebarProps {
  collapsed: boolean;
  /** Desktop only: collapse/expand button. */
  onToggle?: () => void;
  /** Called after a link is chosen (closes the mobile drawer). */
  onNavigate?: () => void;
  /** Rendered inside the mobile drawer (full height, no width animation). */
  inDrawer?: boolean;
  /** Counts shown at the end of an item (GET /api/today/badges: today, unread, needs attention, overdue). */
  badges?: Partial<Record<NavKey, NavBadge[]>>;
}

/** One count next to a sidebar item; `bad` (needs attention) is red, `warn` (overdue) amber, `neutral` grey. */
export interface NavBadge {
  count: number;
  tone?: "neutral" | "warn" | "bad";
  /** Accessible text, e.g. «3 يحتاج انتباه». */
  label: string;
  testId?: string;
}

const BADGE_TONE: Record<NonNullable<NavBadge["tone"]>, string> = {
  neutral: "bg-surface-2 text-foreground",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad text-white",
};

function NavItemLink({
  item,
  collapsed,
  badges = [],
  onNavigate,
}: {
  item: NavItem;
  collapsed: boolean;
  badges?: NavBadge[];
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const shown = badges.filter((b) => b.count > 0);
  const hint = shown.map((b) => b.label).join("، ");
  const strongest = shown.find((b) => b.tone === "bad") ?? shown.find((b) => b.tone === "warn") ?? shown[0];
  const link = (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onNavigate}
      aria-label={collapsed ? (hint ? `${item.label} (${hint})` : item.label) : undefined}
      className={({ isActive }) =>
        cn(
          "relative flex h-10 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground transition-colors duration-150",
          "hover:bg-surface-2 hover:text-foreground",
          collapsed && "justify-center px-0",
          isActive &&
            "bg-brand-soft font-medium text-foreground before:absolute before:inset-y-2 before:start-0 before:w-[3px] before:rounded-full before:bg-primary",
        )
      }
    >
      <Icon className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
      {collapsed && strongest ? (
        <span
          aria-hidden
          className={cn(
            "absolute top-1.5 end-2.5 size-2 rounded-full",
            strongest.tone === "bad" ? "bg-bad" : strongest.tone === "warn" ? "bg-warn" : "bg-primary",
          )}
        />
      ) : null}
      {!collapsed ? <span className="min-w-0 flex-1 truncate">{item.label}</span> : null}
      {!collapsed
        ? shown.map((b) => (
            <span
              key={b.label}
              title={b.label}
              data-testid={b.testId}
              data-tone={b.tone ?? "neutral"}
              className={cn(
                "min-w-6 rounded-sm px-1.5 text-center text-meta font-semibold tabular",
                BADGE_TONE[b.tone ?? "neutral"],
              )}
            >
              <span aria-hidden>{b.count > 99 ? "99+" : b.count}</span>
              <span className="sr-only">{b.label}</span>
            </span>
          ))
        : null}
    </NavLink>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="left">{item.label}</TooltipContent>
    </Tooltip>
  );
}

/** Main navigation on the reading-start side (right): 248 px, collapsible to a 64 px icon rail (DESIGN.md 2). */
export function Sidebar({ collapsed, onToggle, onNavigate, inDrawer, badges = {} }: SidebarProps) {
  const main = NAV_ITEMS.filter((i) => i.group < 4);
  const footer = NAV_ITEMS.filter((i) => i.group === 4);
  const groups = [0, 1, 2, 3].map((g) => main.filter((i) => i.group === g));

  return (
    <nav
      aria-label={ar.nav.mainLabel}
      data-collapsed={collapsed || undefined}
      className={cn(
        "flex flex-col bg-surface",
        inDrawer
          ? "h-full w-full"
          : "sticky top-0 h-dvh shrink-0 border-e transition-[width] duration-200 ease-out motion-reduce:transition-none",
        !inDrawer && (collapsed ? "w-(--sidebar-rail)" : "w-(--sidebar-width)"),
      )}
    >
      <div className={cn("flex h-14 shrink-0 items-center gap-2 border-b", collapsed ? "justify-center px-2" : "px-3")}>
        {!collapsed ? (
          <>
            <BrandMark className="size-8" />
            <span className="min-w-0 flex-1 truncate text-title font-semibold">{ar.app.name}</span>
          </>
        ) : null}
        {onToggle ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggle}
                aria-label={collapsed ? ar.nav.expand : ar.nav.collapse}
                aria-expanded={!collapsed}
                aria-keyshortcuts="["
              >
                {collapsed ? <PanelRightOpen aria-hidden /> : <PanelRightClose aria-hidden />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">{collapsed ? ar.nav.expand : ar.nav.collapse}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      <div className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2">
        {groups.map((items, gi) => (
          <Fragment key={gi}>
            {gi > 0 ? <div role="separator" className="mx-2 my-2 h-px bg-border" /> : null}
            <ul className="flex flex-col gap-0.5">
              {items.map((item) => (
                <li key={item.key}>
                  <NavItemLink item={item} collapsed={collapsed} badges={badges[item.key]} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </Fragment>
        ))}
      </div>

      <div className="border-t px-2 py-2">
        <ul className="flex flex-col gap-0.5">
          {footer.map((item) => (
            <li key={item.key}>
              <NavItemLink item={item} collapsed={collapsed} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
        {!collapsed ? (
          <p className="px-3 pt-1 text-meta text-faint">
            <Ltr>v{__APP_VERSION__}</Ltr>
          </p>
        ) : null}
      </div>
    </nav>
  );
}
