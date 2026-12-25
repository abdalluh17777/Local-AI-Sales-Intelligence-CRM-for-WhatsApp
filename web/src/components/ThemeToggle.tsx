import { Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ar } from "@/lib/i18n/ar";
import { THEME_CHOICES, useTheme, type ThemeChoice } from "@/lib/theme";

const ICONS = { auto: Monitor, light: Sun, dark: Moon } as const;
const LABELS: Record<ThemeChoice, string> = { auto: ar.theme.auto, light: ar.theme.light, dark: ar.theme.dark };

/** Radio items النظام / فاتح / داكن, for use inside any DropdownMenuContent (e.g. the user menu). */
export function ThemeMenuItems() {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemeChoice)}>
      {THEME_CHOICES.map((choice) => {
        const Icon = ICONS[choice];
        return (
          <DropdownMenuRadioItem key={choice} value={choice} data-theme-choice={choice}>
            <Icon aria-hidden />
            {LABELS[choice]}
          </DropdownMenuRadioItem>
        );
      })}
    </DropdownMenuRadioGroup>
  );
}

/** Stand-alone theme switch (icon button + menu), used on the sign-in and setup pages. */
export function ThemeToggle() {
  const { theme, resolvedTheme } = useTheme();
  const Icon = theme === "auto" ? Monitor : resolvedTheme === "dark" ? Moon : Sun;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`${ar.theme.toggle}: ${LABELS[theme]}`}>
              <Icon className="size-5" strokeWidth={1.75} aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{ar.theme.toggle}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuLabel>{ar.theme.label}</DropdownMenuLabel>
        <ThemeMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
