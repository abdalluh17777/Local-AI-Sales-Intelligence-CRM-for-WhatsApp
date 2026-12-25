// localStorage access that never throws (private windows, disabled storage, quota). Only for per-user
// conveniences such as theme, sidebar state and recent searches; nothing here is business data.

export const STORAGE_KEYS = {
  theme: "salesai.theme", // also read by public/theme-init.js before first paint
  sidebar: "salesai.sidebar",
  recentSearch: "salesai.search.recent",
  tableDensity: "salesai.table.density",
} as const;

export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the preference simply is not remembered */
  }
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readStorage(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    writeStorage(key, JSON.stringify(value));
  } catch {
    /* not serialisable: ignore */
  }
}
