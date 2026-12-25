import { flexRender, type Header, type Table as TanstackTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronsUpDown, Rows3, Rows4 } from "lucide-react";
import type { ReactNode } from "react";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDelayedFlag, type Density } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface DataTableShellProps<T> {
  table: TanstackTable<T>;
  /** Accessible name of the table. */
  label: string;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Shown when there are no rows (defaults to a generic empty state). */
  empty?: ReactNode;
  density?: Density;
  onDensityChange?: (d: Density) => void;
  /** Content at the start of the toolbar (filters, search); the density toggle sits at the end. */
  toolbar?: ReactNode;
  /** Height limit of the scroll area; the header stays visible while rows scroll. */
  maxHeight?: string;
  stickyFirstColumn?: boolean;
  onRowClick?: (row: T) => void;
  skeletonRows?: number;
  className?: string;
}

function SortIcon({ dir }: { dir: false | "asc" | "desc" }) {
  if (dir === "asc") return <ArrowUp className="size-3.5" aria-hidden />;
  if (dir === "desc") return <ArrowDown className="size-3.5" aria-hidden />;
  return <ChevronsUpDown className="size-3.5 opacity-40" aria-hidden />;
}

function HeaderCell<T>({ header, sticky }: { header: Header<T, unknown>; sticky: boolean }) {
  const canSort = header.column.getCanSort();
  const sorted = header.column.getIsSorted();
  const content = header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext());
  return (
    <th
      scope="col"
      colSpan={header.colSpan}
      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : canSort ? "none" : undefined}
      style={{ width: header.getSize() !== 150 ? header.getSize() : undefined }}
      className={cn(
        "h-10 border-b bg-surface-2 px-3 text-start align-middle text-meta font-semibold whitespace-nowrap text-muted-foreground",
        sticky && "sticky start-0 z-20",
      )}
    >
      {canSort ? (
        <button
          type="button"
          onClick={header.column.getToggleSortingHandler()}
          className="-mx-1 inline-flex items-center gap-1 rounded-xs px-1 hover:text-foreground"
          title={sorted === "asc" ? ar.table.sortDesc : ar.table.sortAsc}
        >
          {content}
          <SortIcon dir={sorted} />
        </button>
      ) : (
        content
      )}
    </th>
  );
}

/**
 * Wrapper for TanStack Table v8 grids: RTL, sticky header (and optional sticky first column), 40/32 px rows,
 * delayed skeleton rows while loading, inline error with retry, and an empty state. Sorting and filtering stay in
 * the table instance, so pages decide whether to keep them in the URL (DESIGN.md 5).
 */
export function DataTableShell<T>({
  table,
  label,
  isLoading,
  error,
  onRetry,
  empty,
  density = "comfortable",
  onDensityChange,
  toolbar,
  maxHeight,
  stickyFirstColumn,
  onRowClick,
  skeletonRows = 6,
  className,
}: DataTableShellProps<T>) {
  const showSkeleton = useDelayedFlag(Boolean(isLoading));
  const rows = table.getRowModel().rows;
  const columnCount = table.getVisibleLeafColumns().length || 1;
  const rowHeight = density === "compact" ? "h-8" : "h-10";

  let body: ReactNode;
  if (error && !isLoading) {
    body = (
      <tr>
        <td colSpan={columnCount} className="p-4">
          <ErrorState error={error} onRetry={onRetry} />
        </td>
      </tr>
    );
  } else if (isLoading) {
    body = showSkeleton
      ? Array.from({ length: skeletonRows }, (_, i) => (
          <tr key={i} className={cn(rowHeight, "border-b last:border-0")}>
            {Array.from({ length: columnCount }, (__, j) => (
              <td key={j} className="px-3">
                <Skeleton className="h-4 w-3/4" />
              </td>
            ))}
          </tr>
        ))
      : null;
  } else if (rows.length === 0) {
    body = (
      <tr>
        <td colSpan={columnCount} className="p-4">
          {empty ?? <EmptyState compact title={ar.table.empty} className="border-0" />}
        </td>
      </tr>
    );
  } else {
    body = rows.map((row) => (
      <tr
        key={row.id}
        data-state={row.getIsSelected() ? "selected" : undefined}
        onClick={onRowClick ? () => onRowClick(row.original) : undefined}
        className={cn(
          rowHeight,
          "border-b transition-colors last:border-0 hover:bg-surface-2/60 data-[state=selected]:bg-brand-soft",
          onRowClick && "cursor-pointer",
        )}
      >
        {row.getVisibleCells().map((cell, i) => (
          <td
            key={cell.id}
            data-slot="table-cell"
            className={cn(
              "px-3 align-middle text-sm whitespace-nowrap",
              stickyFirstColumn && i === 0 && "sticky start-0 z-10 bg-card",
            )}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>
        ))}
      </tr>
    ));
  }

  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
      {toolbar || onDensityChange ? (
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{toolbar}</div>
          {onDensityChange ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Toggle
                  size="sm"
                  aria-label={`${ar.table.density}: ${density === "compact" ? ar.table.compact : ar.table.comfortable}`}
                  pressed={density === "compact"}
                  onPressedChange={(p) => onDensityChange(p ? "compact" : "comfortable")}
                >
                  {density === "compact" ? <Rows4 aria-hidden /> : <Rows3 aria-hidden />}
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>{ar.table.density}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      <div className="relative w-full overflow-auto" style={maxHeight ? { maxHeight } : undefined}>
        <table aria-label={label} aria-busy={isLoading || undefined} className="w-full caption-bottom border-collapse text-sm">
          <thead className="sticky top-0 z-10">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header, i) => (
                  <HeaderCell key={header.id} header={header} sticky={Boolean(stickyFirstColumn && i === 0)} />
                ))}
              </tr>
            ))}
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
    </div>
  );
}
