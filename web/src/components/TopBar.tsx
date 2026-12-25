import { Menu, Search } from "lucide-react";

import { Kbd } from "@/components/Kbd";
import { Button } from "@/components/ui/button";
import { UserMenu } from "@/features/auth/components/UserMenu";
import { HealthIndicators } from "@/features/health/components/HealthIndicators";
import { NotificationsMenu } from "@/features/notifications/components/NotificationsMenu";
import { ShiftBadge } from "@/features/shifts/components/ShiftBadge";
import { ar } from "@/lib/i18n/ar";

interface TopBarProps {
  onOpenPalette: () => void;
  onShowShortcuts: () => void;
  /** Below 1024 px: opens the navigation drawer. */
  onOpenMenu?: () => void;
}

/**
 * 56 px top bar (DESIGN.md 2): search trigger in the middle; at the end (left) the status cluster:
 * WhatsApp dots, model dot, bell, shift badge, user menu.
 */
export function TopBar({ onOpenPalette, onShowShortcuts, onOpenMenu }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-(--topbar-height) shrink-0 items-center gap-2 border-b bg-surface px-2 md:px-4">
      {onOpenMenu ? (
        <Button variant="ghost" size="icon" onClick={onOpenMenu} aria-label={ar.nav.openMenu}>
          <Menu className="size-5" aria-hidden />
        </Button>
      ) : null}

      <div className="flex min-w-0 flex-1 justify-center">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label={ar.topbar.searchLabel}
          aria-keyshortcuts="Control+K"
          data-testid="search-trigger"
          className="flex h-9 w-full max-w-md items-center gap-2 rounded-md border border-input bg-bg px-3 text-sm text-muted-foreground transition-colors hover:bg-surface-2"
        >
          <Search className="size-4 shrink-0" aria-hidden />
          <span className="hidden min-w-0 flex-1 truncate text-start sm:inline">{ar.topbar.searchPlaceholder}</span>
          <span className="ms-auto hidden items-center gap-1 sm:flex" dir="ltr" aria-hidden>
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <div className="hidden md:flex">
          <HealthIndicators />
        </div>
        <NotificationsMenu />
        <ShiftBadge />
        <UserMenu onShowShortcuts={onShowShortcuts} />
      </div>
    </header>
  );
}
