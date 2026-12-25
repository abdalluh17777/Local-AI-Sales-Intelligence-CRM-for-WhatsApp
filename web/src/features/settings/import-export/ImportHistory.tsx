import { CircleCheck, CircleX, Clock, History } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useImports } from "@/features/settings/import-export/api";
import { ti } from "@/features/settings/import-export/i18n";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { crm } from "@/features/shared-crm/i18n";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

function ImportStatus({ status }: { status: string }) {
  const label = ti.history.statuses[status] ?? status;
  if (status === "completed") return <StatusChip tone="ok" icon={CircleCheck} label={label} />;
  if (status === "failed") return <StatusChip tone="bad" icon={CircleX} label={label} />;
  return <StatusChip tone="neutral" icon={Clock} label={label} />;
}

const HEAD = "px-3 text-meta text-muted-foreground";

/** Past imports, newest first (GET /api/imports, server-side pages). */
export function ImportHistory() {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const imports = useImports(page, size);
  const showSkeleton = useDelayedFlag(imports.isPending);
  const items = imports.data?.items ?? [];

  let body;
  if (imports.isPending) {
    body = showSkeleton ? (
      <div className="flex flex-col gap-2 p-4" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    ) : null;
  } else if (imports.isError) {
    body = <ErrorState className="m-4" error={imports.error} onRetry={() => void imports.refetch()} />;
  } else if (!items.length) {
    body = <EmptyState compact className="m-4" icon={History} title={ti.history.empty} />;
  } else {
    body = (
      <>
        <Table aria-label={ti.history.tableLabel}>
          <TableHeader className="bg-surface-2">
            <TableRow>
              <TableHead className={HEAD}>{ti.history.file}</TableHead>
              <TableHead className={HEAD}>{ti.history.date}</TableHead>
              <TableHead className={HEAD}>{ti.history.sheet}</TableHead>
              <TableHead className={HEAD}>{ti.history.mode}</TableHead>
              <TableHead className={HEAD}>{ti.history.status}</TableHead>
              <TableHead className={HEAD}>{ti.history.imported}</TableHead>
              <TableHead className={HEAD}>{ti.history.updated}</TableHead>
              <TableHead className={HEAD}>{ti.history.skipped}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((r) => (
              <TableRow key={r.id} data-testid="import-history-row">
                <TableCell className="max-w-64 truncate px-3 font-medium" dir="auto" title={r.error ?? undefined}>
                  {r.file_name}
                </TableCell>
                <TableCell className="px-3 tabular">
                  <time dateTime={r.created_at}>{formatDateTime(r.created_at)}</time>
                </TableCell>
                <TableCell className="px-3" dir="auto">
                  {r.sheet ?? crm.common.none}
                </TableCell>
                <TableCell className="px-3">{r.mode ? (ti.commit.modes[r.mode] ?? r.mode) : crm.common.none}</TableCell>
                <TableCell className="px-3">
                  <ImportStatus status={r.status} />
                </TableCell>
                <TableCell className="px-3 tabular">{formatNumber(r.rows_imported)}</TableCell>
                <TableCell className="px-3 tabular">{formatNumber(r.rows_updated)}</TableCell>
                <TableCell className="px-3 tabular">{formatNumber(r.rows_skipped)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Pagination
          className="border-t px-3"
          page={page}
          pageSize={size}
          total={imports.data?.total ?? 0}
          onPageChange={setPage}
          onPageSizeChange={(s) => {
            setSize(s);
            setPage(1);
          }}
          sizes={[10, 25, 50]}
        />
      </>
    );
  }

  return (
    <section aria-labelledby="import-history" className="flex flex-col overflow-hidden rounded-xl border bg-card">
      <h3 id="import-history" className="px-4 pt-4 pb-3 text-title font-semibold">
        {ti.history.title}
      </h3>
      <div className="border-t">{body}</div>
    </section>
  );
}
