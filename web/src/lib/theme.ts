import { createContext, useContext } from "react";

import { readStorage, STORAGE_KEYS } from "@/lib/storage";

/** "auto" follows the operating system (prefers-color-scheme). Applied as <html data-theme="…">. */
export type ThemeChoice = "auto" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_CHOICES: readonly ThemeChoice[] = ["auto", "light", "dark"];

export function readThemeChoice(): ThemeChoice {
  const stored = readStorage(STORAGE_KEYS.theme);
  return stored === "light" || stored === "dark" || stored === "auto" ? stored : "auto";
}

export function applyTheme(choice: ThemeChoice): void {
  document.documentElement.dataset.theme = choice;
}

export interface ThemeContextValue {
  theme: ThemeChoice;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemeChoice) => void;
  /** Flip between light and dark (from "auto", flips away from the current system theme). */
  toggleTheme: () => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
