import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { wa } from "@/features/shared-wa/i18n";
import { formatNumber } from "@/lib/format";
import { useSteps } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface PagerProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
}

/** Server-side pagination footer: "1–50 من 101", previous/next (chevrons point along the reading direction). */
export function Pager({ page, pageSize, total, onPageChange, className }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const step = useSteps(page, onPageChange, 1, pages);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav
      aria-label={wa.common.page(page, pages)}
      className={cn("flex flex-wrap items-center justify-between gap-3 px-1 py-2 text-sm text-muted-foreground", className)}
    >
      <span className="tabular" data-testid="pager-range">
        {wa.common.rangeOf(from, to, total).replace(/\d+/g, (d) => formatNumber(Number(d)))}
      </span>
      <div className="flex items-center gap-2">
        <span className="tabular">{wa.common.page(page, pages)}</span>
        <Button variant="outline" size="icon-sm" onClick={() => step(-1)} disabled={page <= 1} aria-label={wa.common.prevPage}>
          <ChevronRight aria-hidden />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => step(1)}
          disabled={page >= pages}
          aria-label={wa.common.nextPage}
        >
          <ChevronLeft aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
