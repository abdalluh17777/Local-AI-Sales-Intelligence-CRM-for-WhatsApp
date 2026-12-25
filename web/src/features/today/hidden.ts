import { useCallback, useState } from "react";

import { riyadhDay } from "@/features/shared-crm/format";
import { readJson, writeJson } from "@/lib/storage";

const PREFIX = "salesai.today.hidden.";

/** Items hidden for today ("S"): remembered in localStorage per Riyadh day; older days are dropped. */
export function useHiddenToday(): { hidden: Set<string>; hide: (key: string) => void; clear: () => void } {
  const day = riyadhDay();
  const storageKey = PREFIX + day;
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(readJson<string[]>(storageKey, [])));

  const persist = useCallback(
    (next: Set<string>) => {
      writeJson(storageKey, [...next]);
      try {
        for (let i = window.localStorage.length - 1; i >= 0; i--) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(PREFIX) && k !== storageKey) window.localStorage.removeItem(k);
        }
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey],
  );

  const hide = useCallback(
    (key: string) =>
      setHidden((old) => {
        const next = new Set(old);
        next.add(key);
        persist(next);
        return next;
      }),
    [persist],
  );

  const clear = useCallback(() => {
    const next = new Set<string>();
    persist(next);
    setHidden(next);
  }, [persist]);

  return { hidden, hide, clear };
}
