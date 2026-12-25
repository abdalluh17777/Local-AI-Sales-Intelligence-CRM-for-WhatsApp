import { QueryClientProvider } from "@tanstack/react-query";
import { Direction } from "radix-ui";
import type { ReactNode } from "react";

import { queryClient } from "@/app/query-client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/lib/ThemeProvider";

/** App-wide providers: data cache, theme, RTL direction for Radix (menus, arrow keys), tooltips, toasts. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Direction.DirectionProvider dir="rtl">
          <TooltipProvider delayDuration={300}>
            {children}
            <Toaster />
          </TooltipProvider>
        </Direction.DirectionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
