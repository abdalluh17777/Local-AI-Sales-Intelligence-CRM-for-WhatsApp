import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { readStorage, STORAGE_KEYS, writeStorage } from "@/lib/storage";

/** True once `active` has stayed true for `delayMs` (skeletons appear after 150 ms, never as a flicker). */
export function useDelayedFlag(active: boolean, delayMs = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(t);
      setShown(false);
    };
  }, [active, delayMs]);
  return active && shown;
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/**
 * The width of an element, for layouts that depend on the room a component really has (the viewport minus the app
 * sidebar, which is 248 px or folded to 64 px) rather than on the viewport. Returns a callback ref and the width:
 * measured when the element mounts (before the first paint) and on every resize; 0 until it mounts.
 */
export function useElementWidth<T extends HTMLElement>(): [(el: T | null) => (() => void) | undefined, number] {
  const [width, setWidth] = useState(0);
  const ref = useCallback((el: T | null) => {
    if (!el) return undefined;
    setWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      setWidth(box ? box.inlineSize : el.getBoundingClientRect().width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Relative steps (previous / next page) on a value rendered from props or the URL: clicks made before the new value
 * renders build on the last requested value instead of the rendered one, so a quick double click moves two steps.
 * Returns `step(delta)`, clamped to [min, max]; a value change from outside (Back, a link) ends the chain.
 */
export function useSteps(value: number, onChange: (next: number) => void, min: number, max: number): (delta: number) => void {
  const pending = useRef<{ from: number; to: number } | null>(null);
  useEffect(() => {
    pending.current = null;
  }, [value]);
  return (delta: number) => {
    const base = pending.current?.from === value ? pending.current.to : value;
    const to = Math.min(max, Math.max(min, base + delta));
    if (to === base) return;
    pending.current = { from: value, to };
    onChange(to);
  };
}

/** Current time, refreshed every `intervalMs` (timers such as the shift badge). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

/** A boolean remembered in localStorage (wrapped: storage failures only lose the preference). */
export function useStoredFlag(key: string, initial: boolean, onValue = "1"): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(() => {
    const stored = readStorage(key);
    return stored === null ? initial : stored === onValue;
  });
  const update = useCallback(
    (v: boolean) => {
      setValue(v);
      writeStorage(key, v ? onValue : "0");
    },
    [key, onValue],
  );
  return [value, update];
}

export type Density = "comfortable" | "compact";

/** Table row density (40 px / 32 px), remembered per table key. */
export function useTableDensity(tableKey: string): [Density, (d: Density) => void] {
  const [compact, setCompact] = useStoredFlag(`${STORAGE_KEYS.tableDensity}.${tableKey}`, false, "compact");
  return [compact ? "compact" : "comfortable", (d: Density) => setCompact(d === "compact")];
}

/** `navigator.onLine`, updated by the browser's online/offline events (offline banner). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}
