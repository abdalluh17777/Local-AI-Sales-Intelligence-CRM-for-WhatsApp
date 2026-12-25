import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { CircleStop, Users } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { useEnrollments, useStopEnrollment } from "@/features/sequences/api";
import { st } from "@/features/sequences/i18n";
import { ENROLLMENT_STATES } from "@/features/sequences/model";
import { EnrollmentStateChip } from "@/features/shared-wa/components/chips";
import { Panel, SimpleSelect } from "@/features/shared-wa/components/form";
import { Pager } from "@/features/shared-wa/components/Pager";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Enrollment } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";

const t = st.enrollments;
const PAGE_SIZE = 25;
const EMPTY: Enrollment[] = [];

/** Enrollments of one sequence: state filter, server pagination, «إيقاف» for active/paused rows. */
export function EnrollmentsPanel({ sequenceId, action }: { sequenceId: string; action?: ReactNode }) {
  const [state, setState] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [stopping, setStopping] = useState<Enrollment | null>(null);
  const [density, setDensity] = useTableDensity("enrollments");
  const list = useEnrollments({ sequence_id: sequenceId, state, page, page_size: PAGE_SIZE });
  const stop = useStopEnrollment();

  const columns = useMemo<ColumnDef<Enrollment>[]>(
    () => [
      {
        id: "company",
        header: t.cols.company,
        cell: ({ row }) =>
          row.original.company_id ? (
            <Link to={`/companies/${row.original.company_id}`} className="font-medium hover:underline" dir="auto">
              {row.original.company_name ?? row.original.company_id}
            </Link>
          ) : (
            <span className="text-faint">—</span>
          ),
      },
      {
        id: "contact",
        header: t.cols.contact,
        cell: ({ row }) => <span dir="auto">{row.original.contact_name ?? wa.common.none}</span>,
      },
      {
        id: "step",
        header: t.cols.step,
        cell: ({ row }) => {
          const cur = formatNumber(row.original.current_step);
          const total = formatNumber(row.original.steps_total);
          return (
            <span className="tabular" data-testid="enrollment-step">
              <bdi dir="ltr" aria-hidden>
                {t.progress(cur, total)}
              </bdi>
              <span className="sr-only">{t.progressLabel(cur, total)}</span>
            </span>
          );
        },
      },
      { id: "state", header: t.cols.state, cell: ({ row }) => <EnrollmentStateChip state={row.original.state} /> },
      {
        id: "reason",
        header: t.cols.reason,
        cell: ({ row }) =>
          row.original.stop_reason ? (
            <span className="text-muted-foreground">{labelOf(t.stopReason, row.original.stop_reason)}</span>
          ) : (
            <span className="text-faint">—</span>
          ),
      },
      {
        id: "next",
        header: t.cols.next,
        cell: ({ row }) => <span className="tabular">{formatDateTime(row.original.next_run_at)}</span>,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t.cols.actions}</span>,
        cell: ({ row }) =>
          row.original.state === "active" || row.original.state === "paused" ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={t.stopLabel(row.original.company_name ?? row.original.id)}
              onClick={() => setStopping(row.original)}
            >
              <CircleStop aria-hidden />
              {t.stop}
            </Button>
          ) : null,
      },
    ],
    [],
  );

  const rows = list.data?.items;
  const table = useReactTable({ data: rows ?? EMPTY, columns, getCoreRowModel: getCoreRowModel(), getRowId: (r) => r.id });
  const total = list.data?.total ?? 0;

  return (
    <Panel title={t.title} description={t.description} actions={action} testId="enrollments-panel" bodyClassName="p-0 pt-3">
      <DataTableShell
        table={table}
        label={t.tableLabel}
        isLoading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density={density}
        onDensityChange={setDensity}
        className="rounded-none border-x-0 border-b-0"
        toolbar={
          <SimpleSelect
            size="sm"
            label={t.stateLabel}
            value={state}
            onChange={(v) => {
              setState(v);
              setPage(1);
            }}
            noneLabel={t.stateAll}
            options={optionsOf(wa.enrollmentState, ENROLLMENT_STATES)}
            className="w-40"
            testId="enrollment-state"
          />
        }
        empty={<EmptyState compact icon={Users} title={state ? t.emptyFiltered : t.empty} className="border-0" />}
      />
      {total > PAGE_SIZE ? <Pager page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} className="px-4" /> : null}
      <ConfirmDialog
        open={stopping !== null}
        onOpenChange={(o) => {
          if (!o) setStopping(null);
        }}
        title={t.stopTitle}
        description={t.stopBody(stopping?.company_name ?? stopping?.contact_name ?? "")}
        confirmLabel={t.stop}
        variant="danger"
        onConfirm={async () => {
          if (!stopping) return;
          await stop.mutateAsync({ id: stopping.id, sequenceId });
          toast.success(t.stopped);
        }}
      />
    </Panel>
  );
}
