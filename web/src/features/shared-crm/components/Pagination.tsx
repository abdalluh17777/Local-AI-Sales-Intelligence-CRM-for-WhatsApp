import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import { formatNumber } from "@/lib/format";
import { useSteps } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  sizes?: number[];
  className?: string;
}

/** Server-side pagination footer: "1–50 من 101", previous/next (chevrons mirror in RTL), page size. */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  sizes = [25, 50, 100, 200],
  className,
}: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const step = useSteps(page, onPageChange, 1, pages);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav
      aria-label={crm.common.page(page, pages)}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 px-1 py-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <span className="tabular" data-testid="pagination-range">
        {crm.common.rangeOf(from, to, total).replace(/\d+/g, (d) => formatNumber(Number(d)))}
      </span>
      <div className="flex items-center gap-2">
        {onPageSizeChange ? (
          <div className="flex items-center gap-2">
            <span>{crm.common.perPage}</span>
            <SimpleSelect
              size="sm"
              className="w-20"
              label={crm.common.perPage}
              value={String(pageSize)}
              onChange={(v) => v && onPageSizeChange(Number(v))}
              options={sizes.map((s) => ({ value: String(s), label: String(s) }))}
            />
          </div>
        ) : null}
        <span className="tabular">{crm.common.page(page, pages)}</span>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => step(-1)}
          disabled={page <= 1}
          aria-label={crm.common.prevPage}
        >
          <ChevronRight className="rtl:rotate-0 ltr:rotate-180" aria-hidden />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => step(1)}
          disabled={page >= pages}
          aria-label={crm.common.nextPage}
        >
          <ChevronLeft className="rtl:rotate-0 ltr:rotate-180" aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
