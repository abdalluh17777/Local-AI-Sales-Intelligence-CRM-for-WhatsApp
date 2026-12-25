import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Building, CircleCheck, ListChecks, ListX, Minus, X } from "lucide-react";
import { useMemo, useState, type Dispatch, type SetStateAction } from "react";

import { ClassBadge } from "@/components/ClassBadge";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  fetchCompanyBriefs,
  useCompanies,
  useVerifiedCompanyIds,
  type CompanyBrief,
  type CompanyFilter,
} from "@/features/companies/api";
import { CompanyFilters } from "@/features/companies/components/CompanyFilters";
import { LifecycleChip } from "@/features/companies/components/LifecycleChip";
import { companiesText } from "@/features/companies/i18n";
import { FilterChips, InlineError } from "@/features/campaigns/components/bits";
import { ct } from "@/features/campaigns/i18n";
import { byFit, toBrief, type Selection } from "@/features/campaigns/model";
import { RelativeTime } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import { Pager } from "@/features/shared-wa/components/Pager";
import { formatNumber } from "@/lib/format";

const a = ct.audience;
const col = companiesText.columns;
const PAGE_SIZE = 25;
/** Best fit first: the order the audience is resolved in (app.campaigns.audience). */
const SORT = "-fit_score";

interface AudiencePickerProps {
  selected: Selection;
  /** A state setter: every change is applied to the latest selection (a tick made while «select all results» or
   *  the restore is in flight is kept). */
  onChange: Dispatch<SetStateAction<Selection>>;
  /** Filters shown first (a campaign saved before the picker kept its audience as a filter). */
  initialFilter?: CompanyFilter;
  /** The saved / passed selection is still loading. */
  restoring?: boolean;
}

/**
 * Companies of the campaign: the companies grid's filters and search over the active companies, a checkbox per row
 * and per page, «select / unselect all N results» (POST /api/companies/brief: the same filters on the server), and
 * a «selected» view to review and untick. The selection survives filter changes; it is what the audience is built
 * from.
 */
export function AudiencePicker({ selected, onChange, initialFilter, restoring = false }: AudiencePickerProps) {
  const [filter, setFilter] = useState<CompanyFilter>(initialFilter ?? {});
  const [view, setView] = useState<"results" | "selected">("results");
  const [page, setPage] = useState(1);
  const [bulk, setBulk] = useState<"select" | "unselect" | null>(null);
  const [bulkError, setBulkError] = useState<unknown>(null);

  const query = { ...filter, is_archived: false, sort: SORT, page, page_size: PAGE_SIZE };
  // Kept on in the «selected» view too, so the results chip keeps its count.
  const list = useCompanies(query);
  const verified = useVerifiedCompanyIds();
  const selectedCount = useMemo(() => Object.keys(selected).length, [selected]);
  // Sorted only for the «selected» view (up to 20000 rows).
  const selectedList = useMemo(() => (view === "selected" ? Object.values(selected).sort(byFit) : []), [view, selected]);
  const resultsTotal = list.data?.total ?? 0;

  const rows = useMemo<CompanyBrief[]>(
    () =>
      view === "results"
        ? (list.data?.items ?? []).map(toBrief)
        : selectedList.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [view, list.data, selectedList, page],
  );
  const total = view === "results" ? resultsTotal : selectedCount;
  // Unticking the last rows of the last «selected» page leaves it empty: show the page before it.
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (view === "selected" && page > lastPage) setPage(lastPage);

  const allOnPage = rows.length > 0 && rows.every((r) => selected[r.id]);
  const someOnPage = rows.some((r) => selected[r.id]);

  function toggle(items: CompanyBrief[], on: boolean) {
    onChange((prev) => {
      const next = { ...prev };
      for (const c of items) {
        if (on) next[c.id] = next[c.id] ?? c;
        else delete next[c.id];
      }
      return next;
    });
  }

  async function bulkResults(mode: "select" | "unselect") {
    setBulk(mode);
    setBulkError(null);
    try {
      const res = await fetchCompanyBriefs({ ...filter, is_archived: false, sort: SORT });
      toggle(res.items, mode === "select");
    } catch (err) {
      setBulkError(err);
    } finally {
      setBulk(null);
    }
  }

  function changeFilter(f: CompanyFilter) {
    setFilter(f);
    setPage(1);
  }

  const columns: ColumnDef<CompanyBrief>[] = [
    {
      id: "select",
      size: 44,
      header: () => (
        <Checkbox
          checked={allOnPage ? true : someOnPage ? "indeterminate" : false}
          onCheckedChange={(v) => toggle(rows, v === true)}
          disabled={rows.length === 0}
          aria-label={crm.common.selectAll}
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={Boolean(selected[row.original.id])}
          onCheckedChange={(v) => toggle([row.original], v === true)}
          aria-label={crm.common.selectRow(row.original.name)}
        />
      ),
    },
    {
      id: "name",
      header: col.name,
      cell: ({ row }) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="max-w-72 truncate font-medium" dir="auto" title={row.original.name}>
            {row.original.name}
          </span>
          {row.original.is_archived ? (
            <span className="rounded-sm bg-surface-2 px-1.5 text-meta text-muted-foreground">{companiesText.archivedBadge}</span>
          ) : null}
        </span>
      ),
    },
    { id: "city", header: col.city, cell: ({ row }) => row.original.city ?? <span className="text-faint">—</span> },
    { id: "audit_class", header: col.class, cell: ({ row }) => <ClassBadge value={row.original.audit_class} /> },
    {
      id: "fit_score",
      header: col.score,
      cell: ({ row }) => (
        <span className="tabular">{row.original.fit_score !== null ? formatNumber(Math.round(row.original.fit_score)) : "—"}</span>
      ),
    },
    { id: "lifecycle_stage", header: col.stage, cell: ({ row }) => <LifecycleChip stage={row.original.lifecycle_stage} /> },
    {
      id: "verified",
      header: col.verified,
      cell: ({ row }) =>
        verified.data?.has(row.original.id) ? (
          <span className="inline-flex items-center text-ok" title={companiesText.verifiedYes} data-testid="verified-yes">
            <CircleCheck className="size-4" aria-hidden />
            <span className="sr-only">{companiesText.verifiedYes}</span>
          </span>
        ) : (
          <span className="inline-flex items-center text-faint" title={companiesText.verifiedNo}>
            <Minus className="size-4" aria-hidden />
            <span className="sr-only">{companiesText.verifiedNo}</span>
          </span>
        ),
    },
    {
      id: "last_contact",
      header: col.lastContact,
      cell: ({ row }) =>
        row.original.last_contact_at ? (
          <RelativeTime value={row.original.last_contact_at} />
        ) : (
          <span className="text-muted-foreground">{companiesText.never}</span>
        ),
    },
  ];

  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
  });

  return (
    <section className="flex flex-col gap-3" aria-label={a.companies} data-testid="audience-picker">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips
          label={a.view}
          testId="picker-view"
          value={view}
          onChange={(v) => {
            setView(v === "selected" ? "selected" : "results");
            setPage(1);
          }}
          options={[
            { value: "results", label: a.viewResults, count: list.data ? resultsTotal : undefined },
            { value: "selected", label: a.viewSelected, count: selectedCount },
          ]}
        />
        <p className="text-sm font-semibold" role="status" data-testid="selected-count">
          {restoring ? a.restoring : a.selectedCount(formatNumber(selectedCount))}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {view === "results" ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void bulkResults("select")}
              disabled={bulk !== null || resultsTotal === 0 || restoring}
              data-testid="select-all-results"
            >
              <ListChecks aria-hidden />
              {bulk === "select" ? a.selecting : a.selectAllResults(formatNumber(resultsTotal))}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void bulkResults("unselect")}
              disabled={bulk !== null || resultsTotal === 0 || selectedCount === 0 || restoring}
              data-testid="unselect-results"
            >
              <ListX aria-hidden />
              {bulk === "unselect" ? a.selecting : a.unselectResults}
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange({})}
          disabled={selectedCount === 0 || bulk !== null}
          data-testid="clear-selection"
        >
          <X aria-hidden />
          {a.clearSelection}
        </Button>
      </div>
      <InlineError error={bulkError} testId="picker-error" />

      <DataTableShell
        table={table}
        label={a.companies}
        isLoading={view === "results" ? list.isPending : restoring}
        error={view === "results" && list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        maxHeight="min(60dvh, 640px)"
        skeletonRows={8}
        toolbar={view === "results" ? <CompanyFilters filter={filter} onChange={changeFilter} hideArchived /> : undefined}
        empty={
          <EmptyState
            compact
            className="border-0"
            icon={Building}
            title={view === "results" ? a.noResults : a.noSelected}
            description={view === "results" ? a.noResultsHint : undefined}
          />
        }
      />
      {total > PAGE_SIZE ? <Pager page={Math.min(page, lastPage)} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} /> : null}
    </section>
  );
}
