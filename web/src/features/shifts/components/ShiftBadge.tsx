import { Clock, Play } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useCurrentShift } from "@/features/shifts/api";
import { ShiftPanel } from "@/features/shifts/components/ShiftPanel";
import { OPEN_SHIFT_PANEL_EVENT } from "@/features/shifts/events";
import { formatElapsed } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

/** "وردية: <name> · hh:mm", or an outlined "ابدأ وردية" button; opens the shift panel in a drawer. */
export function ShiftBadge() {
  const [open, setOpen] = useState(false);
  const { data: shift, isPending } = useCurrentShift();
  const now = useNow(30_000);

  useEffect(() => {
    const listener = () => setOpen(true);
    window.addEventListener(OPEN_SHIFT_PANEL_EVENT, listener);
    return () => window.removeEventListener(OPEN_SHIFT_PANEL_EVENT, listener);
  }, []);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {shift ? (
          <Button variant="ghost" className="gap-2 px-2" data-testid="shift-badge" title={ar.shift.open}>
            <Clock className="size-4 text-ok" aria-hidden />
            <span className="sr-only max-w-40 truncate md:not-sr-only">{ar.shift.badge(shift.user_name)}</span>
            <span className="text-muted-foreground" aria-hidden>
              ·
            </span>
            <time className="font-semibold tabular" dir="ltr" data-testid="shift-badge-elapsed">
              {formatElapsed(shift.started_at, now)}
            </time>
          </Button>
        ) : (
          <Button variant="outline" size="sm" data-testid="shift-badge" disabled={isPending}>
            <Play aria-hidden />
            {ar.shift.start}
          </Button>
        )}
      </SheetTrigger>
      <SheetContent side="end" className="w-full sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle>{ar.shift.panelTitle}</SheetTitle>
          <SheetDescription className="sr-only">{ar.shift.noneHint}</SheetDescription>
        </SheetHeader>
        <div className="overflow-y-auto px-4 pb-4">
          <ShiftPanel onDone={() => setOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
