import { Check } from "lucide-react";

import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

/** "تم الحفظ" chip shown next to a section's save button after a successful save (DESIGN.md 4, settings). */
export function SavedChip({ visible, className }: { visible: boolean; className?: string }) {
  return (
    <span role="status" aria-live="polite" className={cn("inline-flex min-h-6 items-center", className)}>
      {visible ? (
        <span className="inline-flex items-center gap-1 rounded-sm bg-ok-soft px-2 py-0.5 text-meta font-medium text-ok">
          <Check className="size-3.5" aria-hidden />
          {ar.common.saved}
        </span>
      ) : null}
    </span>
  );
}
