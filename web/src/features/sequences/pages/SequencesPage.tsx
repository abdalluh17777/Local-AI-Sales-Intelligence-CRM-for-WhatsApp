import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { CirclePause, CirclePlay, ListOrdered, Plus } from "lucide-react";
import { Link, useNavigate } from "react-router";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { useSequences } from "@/features/sequences/api";
import { st } from "@/features/sequences/i18n";
import { ENROLLMENT_STATES } from "@/features/sequences/model";
import { RelativeTime } from "@/features/shared-wa/components/form";
import { ENROLLMENT_TONE, labelOf, wa } from "@/features/shared-wa/i18n";
import type { Sequence } from "@/features/shared-wa/types";
import { formatNumber } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

const s = ar.screens.sequences;
const EMPTY: Sequence[] = [];
const t = st.list;

const DOT: Record<string, string> = { ok: "bg-ok", warn: "bg-warn", info: "bg-info", neutral: "bg-faint", bad: "bg-bad" };

/** Enrollment counts by state: "نشط 3 · اكتمل 1" (dot + label + number, never colour alone). */
function EnrollmentCounts({ counts }: { counts: Record<string, number> }) {
  const known = ENROLLMENT_STATES.filter((k) => (counts[k] ?? 0) > 0);
  const extra = Object.keys(counts).filter((k) => !ENROLLMENT_STATES.includes(k) && (counts[k] ?? 0) > 0);
  const keys = [...known, ...extra];
  if (!keys.length) return <span className="text-faint">{t.noEnrollments}</span>;
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1" data-testid="enrollment-counts">
      {keys.map((k) => (
        <li key={k} className="inline-flex items-center gap-1 text-meta" data-state={k}>
          <span aria-hidden className={cn("size-1.5 rounded-full", DOT[ENROLLMENT_TONE[k] ?? "neutral"])} />
          <span className="text-muted-foreground">{labelOf(wa.enrollmentState, k)}</span>
          <span className="font-semibold tabular">{formatNumber(counts[k] ?? 0)}</span>
        </li>
      ))}
    </ul>
  );
}

const columns: ColumnDef<Sequence>[] = [
  {
    id: "name",
    header: t.cols.name,
    size: 260,
    cell: ({ row }) => (
      <div className="flex min-w-0 flex-col">
        <Link to={`/sequences/${row.original.id}`} className="max-w-72 truncate font-medium hover:underline" dir="auto">
          {row.original.name}
        </Link>
        {row.original.description ? (
          <span className="max-w-72 truncate text-meta text-muted-foreground" dir="auto">
            {row.original.description}
          </span>
        ) : null}
      </div>
    ),
  },
  {
    id: "status",
    header: t.cols.status,
    cell: ({ row }) =>
      row.original.is_active ? (
        <StatusChip tone="ok" icon={CirclePlay} label={t.active} />
      ) : (
        <StatusChip tone="neutral" icon={CirclePause} label={t.inactive} />
      ),
  },
  {
    id: "steps",
    header: t.cols.steps,
    cell: ({ row }) => (
      <span className="tabular" data-col="steps">
        {formatNumber(row.original.steps.length)}
      </span>
    ),
  },
  {
    id: "enrollments",
    header: t.cols.enrollments,
    cell: ({ row }) => <EnrollmentCounts counts={row.original.enrollment_counts} />,
  },
  { id: "updated", header: t.cols.updated, cell: ({ row }) => <RelativeTime value={row.original.updated_at} /> },
];

/** التسلسلات: all sequences (GET /api/sequences is a bare array) with steps and enrollment counts by state. */
export default function SequencesPage() {
  const navigate = useNavigate();
  const list = useSequences();
  const [density, setDensity] = useTableDensity("sequences");
  useNewRecordShortcut(() => void navigate("/sequences/new"));
  const table = useReactTable({
    data: list.data ?? EMPTY,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => r.id,
  });

  const newButton = (
    <Button asChild>
      <Link to="/sequences/new">
        <Plus aria-hidden />
        {t.newSequence}
      </Link>
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col">
      <PageHeader title={s.title} description={s.description} actions={newButton} />
      <DataTableShell
        table={table}
        label={t.tableLabel}
        isLoading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        density={density}
        onDensityChange={setDensity}
        stickyFirstColumn
        empty={<EmptyState compact icon={ListOrdered} title={t.empty} action={newButton} className="border-0" />}
      />
    </div>
  );
}
