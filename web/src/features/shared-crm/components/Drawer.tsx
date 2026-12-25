import type { ReactNode } from "react";

import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Width class (default 480 px; "wide" 720 px). */
  size?: "default" | "wide";
  className?: string;
  testId?: string;
}

/** Side drawer from the end edge (left in RTL, DESIGN 5) with a scrolling body and a sticky footer. */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = "default",
  className,
  testId,
}: DrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="end"
        data-testid={testId}
        className={cn("w-full gap-0 p-0", size === "wide" ? "sm:max-w-[720px]" : "sm:max-w-[480px]", className)}
      >
        <SheetHeader className="border-b pe-12">
          <SheetTitle className="text-title">{title}</SheetTitle>
          {description ? (
            <SheetDescription>{description}</SheetDescription>
          ) : (
            <SheetDescription className="sr-only">{title}</SheetDescription>
          )}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer ? <SheetFooter className="mt-0 flex-row flex-wrap justify-end gap-2 border-t">{footer}</SheetFooter> : null}
      </SheetContent>
    </Sheet>
  );
}
