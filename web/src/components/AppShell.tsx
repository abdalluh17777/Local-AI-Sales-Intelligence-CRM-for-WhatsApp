import { Suspense, useState, type ComponentProps } from "react";
import { Outlet, useLocation, useNavigation } from "react-router";

import { GO_TARGETS } from "@/app/nav";
import { Banner } from "@/components/Banner";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LiveBridge } from "@/components/LiveBridge";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useMe } from "@/features/auth/api";
import { useHealth } from "@/features/health/api";
import { CommandPalette } from "@/features/search/components/CommandPalette";
import { useTodayBadges, type TodayBadges } from "@/features/today/badges";
import type { NavKey } from "@/app/nav";
import type { NavBadge } from "@/components/Sidebar";
import { useMediaQuery, useStoredFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { LiveProvider } from "@/lib/live/LiveProvider";
import { useGlobalShortcuts } from "@/lib/shortcuts/useGlobalShortcuts";
import { STORAGE_KEYS } from "@/lib/storage";
import { cn } from "@/lib/utils";

/** Thin progress bar while a lazy screen or a loader is pending. */
function NavigationProgress() {
  const navigation = useNavigation();
  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 origin-right bg-primary transition-transform duration-200",
        navigation.state === "idle" ? "scale-x-0" : "scale-x-75",
      )}
    />
  );
}

/** Sidebar counts from GET /api/today/badges (DESIGN.md 2: اليوم, الوارد unread + needs attention, المهام overdue). */
function navBadges(b: TodayBadges | null): Partial<Record<NavKey, NavBadge[]>> {
  if (!b) return {};
  return {
    today: [{ count: b.today, label: ar.nav.badgeToday(b.today), testId: "badge-today" }],
    inbox: [
      { count: b.needs_attention, tone: "bad", label: ar.nav.badgeAttention(b.needs_attention), testId: "badge-attention" },
      { count: b.inbox_unread, label: ar.nav.badgeUnread(b.inbox_unread), testId: "badge-unread" },
    ],
    tasks: [{ count: b.overdue, tone: "warn", label: ar.nav.badgeOverdue(b.overdue), testId: "badge-overdue" }],
  };
}

/** The sidebar with its live counts (rendered inside LiveProvider so the badges refresh on live events). */
function ConnectedSidebar(props: Omit<ComponentProps<typeof Sidebar>, "badges">) {
  const badges = navBadges(useTodayBadges());
  return <Sidebar {...props} badges={badges} />;
}

/**
 * Authenticated layout: sidebar on the right (248 px / 64 px rail, drawer below 1024 px), top bar, banner,
 * content, command palette, shortcuts sheet and the live-events channel (DESIGN.md 2).
 */
export function AppShell() {
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const [collapsed, setCollapsed] = useStoredFlag(STORAGE_KEYS.sidebar, false, "collapsed");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const location = useLocation();
  // Readiness marker for automation (the e2e suite waits for it): the signed-in user is loaded and /api/health has
  // answered at least once (ok or error), so the top-bar status cluster shows real values. Same queries as TopBar.
  const me = useMe();
  const health = useHealth();
  const ready = me.isSuccess && health.isFetched;

  useGlobalShortcuts({
    openPalette: () => setPaletteOpen(true),
    openHelp: () => setHelpOpen(true),
    toggleSidebar: () => (isDesktop ? setCollapsed(!collapsed) : setDrawerOpen((o) => !o)),
    goTargets: GO_TARGETS,
  });

  return (
    <LiveProvider>
      <LiveBridge />
      <NavigationProgress />
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
      >
        {ar.nav.skipToContent}
      </a>
      <div className="flex min-h-dvh bg-bg" data-testid="app-shell" data-ready={ready ? "true" : "false"}>
        {isDesktop ? (
          <ConnectedSidebar collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />
        ) : (
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetContent side="start" className="w-(--sidebar-width) max-w-[85vw] gap-0 p-0" showCloseButton={false}>
              <SheetTitle className="sr-only">{ar.nav.mainLabel}</SheetTitle>
              <SheetDescription className="sr-only">{ar.app.name}</SheetDescription>
              <ConnectedSidebar collapsed={false} inDrawer onNavigate={() => setDrawerOpen(false)} />
            </SheetContent>
          </Sheet>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            onOpenPalette={() => setPaletteOpen(true)}
            onShowShortcuts={() => setHelpOpen(true)}
            onOpenMenu={isDesktop ? undefined : () => setDrawerOpen(true)}
          />
          <Banner />
          <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-4 outline-none md:p-6">
            <ErrorBoundary resetKey={location.pathname}>
              <Suspense fallback={null}>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onShowShortcuts={() => setHelpOpen(true)} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </LiveProvider>
  );
}
