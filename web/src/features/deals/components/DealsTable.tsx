// Table view of /deals: server-side sort (URL `sort=field|-field`) and pagination, row click opens the deal.

import { getCoreRowModel, useReactTable, type ColumnDef, type SortingState, type Updater } from "@tanstack/react-table";
import { useMemo, type MouseEvent } from "react";
import { Link, useNavigate } from "react-router";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { useDeals, type DealFilter } from "@/features/deals/api";
import { DealStatusChip, OwnerAvatar, PlanChip } from "@/features/deals/components/DealBits";
import { dl } from "@/features/deals/i18n";
import { PAGE_SIZES } from "@/features/deals/params";
import { MoneySar } from "@/features/shared-crm/components/bits";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { crm } from "@/features/shared-crm/i18n";
import type { Deal } from "@/features/shared-crm/types";
import { formatDate } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";

const stop = (e: MouseEvent) => e.stopPropagation();

interface DealsTableProps {
  filter: Omit<DealFilter, "sort" | "page" | "page_size">;
  sort: string | null;
  page: number;
  size: number;
  onSort: (sort: string | null) => void;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}

export function DealsTable({ filter, sort, page, size, onSort, onPage, onSize }: DealsTableProps) {
  const navigate = useNavigate();
  const deals = useDeals({ ...filter, sort: sort ?? undefined, page, page_size: size });
  const [density, setDensity] = useTableDensity("deals");
  const sorting: SortingState = sort ? [{ id: sort.replace(/^-/, ""), desc: sort.startsWith("-") }] : [];

  const columns = useMemo<ColumnDef<Deal>[]>(
    () => [
      {
        id: "title",
        accessorKey: "title",
        header: dl.columns.title,
        cell: ({ row }) => (
          <Link
            to={`/deals/${encodeURIComponent(row.original.id)}`}
            onClick={stop}
            className="block max-w-80 truncate font-medium hover:underline"
            dir="auto"
            title={row.original.title}
          >
            {row.original.title}
          </Link>
        ),
      },
      {
        id: "company",
        header: dl.columns.company,
        enableSorting: false,
        cell: ({ row }) => (
          <Link
            to={`/companies/${encodeURIComponent(row.original.company_id)}`}
            onClick={stop}
            className="block max-w-64 truncate text-brand hover:underline"
            dir="auto"
          >
            {row.original.company_name ?? crm.common.none}
          </Link>
        ),
      },
      {
        id: "stage",
        header: dl.columns.stage,
        enableSorting: false,
        cell: ({ row }) => <span dir="auto">{row.original.stage_name ?? crm.common.none}</span>,
      },
      {
        id: "plan",
        header: dl.columns.plan,
        enableSorting: false,
        cell: ({ row }) => <PlanChip plan={row.original.plan} />,
      },
      {
        id: "value_sar",
        accessorKey: "value_sar",
        header: dl.columns.value,
        cell: ({ row }) => <MoneySar value={row.original.value_sar} />,
      },
      {
        id: "probability",
        accessorKey: "probability",
        header: dl.columns.probability,
        cell: ({ row }) => <span className="tabular">{row.original.probability === null ? crm.common.none : `${row.original.probability}%`}</span>,
      },
      {
        id: "expected_close_on",
        accessorKey: "expected_close_on",
        header: dl.columns.expectedClose,
        cell: ({ row }) => <span className="tabular">{formatDate(row.original.expected_close_on)}</span>,
      },
      {
        id: "owner",
        header: dl.columns.owner,
        enableSorting: false,
        cell: ({ row }) =>
          row.original.owner_name ? (
            <span className="flex items-center gap-2">
              <OwnerAvatar name={row.original.owner_name} decorative />
              <span>{row.original.owner_name}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">{crm.common.unassigned}</span>
          ),
      },
      {
        id: "status",
        header: dl.columns.status,
        enableSorting: false,
        cell: ({ row }) => <DealStatusChip status={row.original.status} />,
      },
    ],
    [],
  );

  function onSortingChange(updater: Updater<SortingState>) {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    const first = next[0];
    onSort(first ? `${first.desc ? "-" : ""}${first.id}` : null);
  }

  const table = useReactTable({
    data: deals.data?.items ?? [],
    columns,
    state: { sorting },
    onSortingChange,
    manualSorting: true,
    manualPagination: true,
    enableMultiSort: false,
    sortDescFirst: false,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });

  return (
    <div className="flex flex-col gap-1">
      <DataTableShell
        table={table}
        label={dl.tableLabel}
        isLoading={deals.isPending}
        error={deals.error}
        onRetry={() => void deals.refetch()}
        density={density}
        onDensityChange={setDensity}
        stickyFirstColumn
        onRowClick={(d) => void navigate(`/deals/${encodeURIComponent(d.id)}`)}
        empty={<EmptyState compact title={dl.tableEmpty} className="border-0" />}
      />
      {deals.data && deals.data.total > 0 ? (
        <Pagination page={page} pageSize={size} total={deals.data.total} onPageChange={onPage} onPageSizeChange={onSize} sizes={PAGE_SIZES} />
      ) : null}
    </div>
  );
}
