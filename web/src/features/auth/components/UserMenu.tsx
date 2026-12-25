import { ChevronDown, Keyboard, LogOut } from "lucide-react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { ThemeMenuItems } from "@/components/ThemeToggle";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser, useLogout } from "@/features/auth/api";
import { ar } from "@/lib/i18n/ar";
import { initials } from "@/lib/text";

/** User menu: theme (النظام / فاتح / داكن), keyboard shortcuts, sign out (DESIGN.md 2). */
export function UserMenu({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const user = useCurrentUser();
  const logout = useLogout();
  const navigate = useNavigate();

  function signOut() {
    logout.mutate(undefined, {
      onSettled: () => {
        toast.success(ar.auth.loggedOut);
        void navigate("/login", { replace: true });
      },
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="gap-2 px-1.5" aria-label={ar.topbar.userMenu} data-testid="user-menu">
          <Avatar className="size-8">
            <AvatarFallback className="bg-brand-soft text-meta font-semibold text-brand">
              {initials(user?.name ?? "?")}
            </AvatarFallback>
          </Avatar>
          <span className="hidden max-w-32 truncate text-sm lg:inline">{user?.name}</span>
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="truncate text-sm font-semibold">{user?.name}</span>
          <span className="truncate text-meta font-normal text-muted-foreground">
            <Ltr>{user?.email}</Ltr>
            {user ? ` · ${ar.roles[user.role]}` : null}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">{ar.theme.label}</DropdownMenuLabel>
        <ThemeMenuItems />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onShowShortcuts}>
          <Keyboard aria-hidden />
          {ar.topbar.shortcuts}
          <DropdownMenuShortcut dir="ltr">Ctrl+/</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={signOut}>
          <LogOut className="rtl:-scale-x-100" aria-hidden />
          {ar.auth.logout}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
