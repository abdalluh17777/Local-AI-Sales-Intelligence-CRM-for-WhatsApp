import { useQueries } from "@tanstack/react-query";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  Building,
  ChevronsUpDown,
  CircleCheck,
  Columns3,
  Copy,
  Download,
  Minus,
  Plus,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { ClassBadge } from "@/components/ClassBadge";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { companyKeys, useCompanies, useVerifiedCompanyIds } from "@/features/companies/api";
import { AddCompanyDialog } from "@/features/companies/components/AddCompanyDialog";
import { BulkBar } from "@/features/companies/components/BulkBar";
import { CompanyFilters } from "@/features/companies/components/CompanyFilters";
import { LifecycleChip } from "@/features/companies/components/LifecycleChip";
import { SavedViews, type ViewSnapshot } from "@/features/companies/components/SavedViews";
import {
  DEFAULT_HIDDEN,
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  readFilters,
  TOGGLEABLE_COLUMNS,
  viewColumns,
  viewFilters,
  viewSort,
  writeFilters,
} from "@/features/companies/filters";
import { companiesText } from "@/features/companies/i18n";
import { useCustomFields, useUserNames } from "@/features/shared-crm/api";
import { RelativeTime, TagChip } from "@/features/shared-crm/components/bits";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { toQueryString } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import { lastContactAt } from "@/features/shared-crm/research";
import type { Company, SavedView } from "@/features/shared-crm/types";
import { api } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";
import { readJson, writeJson } from "@/lib/storage";

const COLS_KEY = "memar.examplepanies.columns";
const c = companiesText.columns;

function defaultVisibility(): VisibilityState {
  const stored = readJson<VisibilityState | null>(COLS_KEY, null);
  if (stored) return stored;
  return Object.fromEntries(TOGGLEABLE_COLUMNS.map((id) => [id, !DEFAULT_HIDDEN.has(id)]));
}

function SortButton({
  label,
  field,
  sort,
  onSort,
}: {
  label: string;
  field: string;
  sort: string;
  onSort: (s: string) => void;
}) {
  const dir = sort === field ? "asc" : sort === `-${field}` ? "desc" : null;
  return (
    <button
      type="button"
      onClick={() => onSort(dir === "asc" ? `-${field}` : field)}
      className="-mx-1 inline-flex items-center gap-1 rounded-xs px-1 hover:text-foreground"
      data-sort={dir ?? "none"}
    >
      {label}
      {dir === "asc" ? (
        <ArrowUp className="size-3.5" aria-hidden />
      ) : dir === "desc" ? (
        <ArrowDown className="size-3.5" aria-hidden />
      ) : (
        <ChevronsUpDown className="size-3.5 opacity-40" aria-hidden />
      )}
    </button>
  );
}

/** الشركات: server-side grid with saved views, filters in the URL, column chooser, bulk bar (DESIGN 4.3, 5). */
export default function CompaniesPage() {
  useCrmLiveRefresh();
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => readFilters(params), [params]);
  const sort = params.get("sort") ?? DEFAULT_SORT;
  const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const pageSize = Number(params.get("size") ?? DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE;
  const viewId = params.get("view");

  const list = useCompanies({ ...filter, sort, page, page_size: pageSize });
  const verified = useVerifiedCompanyIds();
  const userName = useUserNames();
  const customFields = useCustomFields("company");
  const [density, setDensity] = useTableDensity("companies");
  const [visibility, setVisibility] = useState<VisibilityState>(defaultVisibility);
  const [selected, setSelected] = useState<Record<string, Company>>({});
  const [adding, setAdding] = useState(false);
  useNewRecordShortcut(() => setAdding(true));

  const rows = useMemo(() => list.data?.items ?? [], [list.data]);
  const cfColumns = (customFields.data ?? []).map((f) => ({ id: `cf_${f.key}`, field: f }));
  const cfVisible = cfColumns.some((col) => visibility[col.id]);
  const customValues = useQueries({
    queries: rows.map((r) => ({
      queryKey: companyKeys.customValues(r.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<Record<string, unknown>>(`/api/companies/${encodeURIComponent(r.id)}/custom-values`, { signal }),
      enabled: cfVisible,
      staleTime: 60_000,
    })),
  });
  const cfById = new Map(rows.map((r, i) => [r.id, customValues[i]?.data]));

  function update(next: URLSearchParams) {
    setParams(next, { replace: true });
  }
  function setSort(s: string) {
    const next = new URLSearchParams(params);
    next.set("sort", s);
    next.delete("page");
    update(next);
  }
  function setPage(p: number) {
    const next = new URLSearchParams(params);
    if (p <= 1) next.delete("page");
    else next.set("page", String(p));
    update(next);
  }
  function setSize(s: number) {
    const next = new URLSearchParams(params);
    next.set("size", String(s));
    next.delete("page");
    update(next);
  }
  function applyView(view: SavedView | null) {
    const next = writeFilters(new URLSearchParams(), view ? viewFilters(view.filters_json) : {});
    if (view) {
      next.set("view", view.id);
      const s = viewSort(view.sort_json);
      if (s) next.set("sort", s);
      const cols = viewColumns(view.columns_json);
      if (cols) setVisibility((old) => ({ ...old, ...cols }));
    }
    const size = params.get("size");
    if (size) next.set("size", size);
    update(next);
  }
  function changeVisibility(next: VisibilityState) {
    setVisibility(next);
    if (!viewId) writeJson(COLS_KEY, next);
  }
  const snapshot = (): ViewSnapshot => ({
    filters_json: { ...filter },
    sort_json: sort,
    columns_json: Object.entries(visibility).map(([id, visible]) => ({ id, visible })),
  });

  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected[id]);
  const someOnPage = pageIds.some((id) => selected[id]);
  const selectedList = Object.values(selected);

  const columns: ColumnDef<Company>[] = [
    {
      id: "name",
      enableHiding: false,
      size: 280,
      header: () => (
        <span className="flex items-center gap-2">
          <Checkbox
            checked={allOnPage ? true : someOnPage ? "indeterminate" : false}
            onCheckedChange={(v) =>
              setSelected((old) => {
                const next = { ...old };
                for (const r of rows) {
                  if (v === true) next[r.id] = r;
                  else delete next[r.id];
                }
                return next;
              })
            }
            aria-label={crm.common.selectAll}
          />
          <SortButton label={c.name} field="name" sort={sort} onSort={setSort} />
        </span>
      ),
      cell: ({ row }) => {
        const co = row.original;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <Checkbox
              checked={Boolean(selected[co.id])}
              onCheckedChange={(v) =>
                setSelected((old) => {
                  const next = { ...old };
                  if (v === true) next[co.id] = co;
                  else delete next[co.id];
                  return next;
                })
              }
              aria-label={crm.common.selectRow(co.name)}
            />
            <Link
              to={`/companies/${co.id}`}
              className="max-w-72 truncate font-medium hover:underline"
              dir="auto"
              title={co.name}
            >
              {co.name}
            </Link>
            {co.is_archived ? (
              <span className="rounded-sm bg-surface-2 px-1.5 text-meta text-muted-foreground">
                {companiesText.archivedBadge}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: "city",
      header: () => <SortButton label={c.city} field="city" sort={sort} onSort={setSort} />,
      cell: ({ row }) => row.original.city ?? <span className="text-faint">—</span>,
    },
    {
      id: "audit_class",
      header: () => <SortButton label={c.class} field="audit_class" sort={sort} onSort={setSort} />,
      cell: ({ row }) => <ClassBadge value={row.original.audit_class} />,
    },
    {
      id: "fit_score",
      header: () => <SortButton label={c.score} field="fit_score" sort={sort} onSort={setSort} />,
      cell: ({ row }) => (
        <span className="tabular">
          {row.original.fit_score !== null ? formatNumber(Math.round(row.original.fit_score)) : "—"}
        </span>
      ),
    },
    {
      id: "lifecycle_stage",
      header: () => <SortButton label={c.stage} field="lifecycle_stage" sort={sort} onSort={setSort} />,
      cell: ({ row }) => <LifecycleChip stage={row.original.lifecycle_stage} />,
    },
    {
      id: "owner",
      header: c.owner,
      cell: ({ row }) =>
        userName(row.original.owner_user_id) ?? <span className="text-muted-foreground">{crm.common.unassigned}</span>,
    },
    {
      id: "tags",
      header: c.tags,
      cell: ({ row }) => {
        const tags = row.original.tags ?? [];
        if (!tags.length) return <span className="text-faint">—</span>;
        return (
          <span className="flex items-center gap-1">
            {tags.slice(0, 2).map((tg) => (
              <TagChip key={tg.id} name={tg.name} color={tg.color} />
            ))}
            {tags.length > 2 ? (
              <span className="text-meta text-muted-foreground">{companiesText.moreTags(tags.length - 2)}</span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: "last_contact",
      header: c.lastContact,
      cell: ({ row }) => {
        const at = lastContactAt(row.original);
        return at ? <RelativeTime value={at} /> : <span className="text-muted-foreground">{companiesText.never}</span>;
      },
    },
    {
      id: "verified",
      header: c.verified,
      cell: ({ row }) =>
        verified.data?.has(row.original.id) ? (
          <span
            className="inline-flex items-center gap-1 text-ok"
            title={companiesText.verifiedYes}
            data-testid="verified-yes"
          >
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
    { id: "type", header: c.type, cell: ({ row }) => row.original.type ?? <span className="text-faint">—</span> },
    {
      id: "targeting_decision",
      header: c.decision,
      cell: ({ row }) => <span className="block max-w-48 truncate">{row.original.targeting_decision ?? "—"}</span>,
    },
    ...cfColumns.map((col): ColumnDef<Company> => ({
      id: col.id,
      header: col.field.label_ar,
      cell: ({ row }) => {
        const v = cfById.get(row.original.id)?.[col.field.key];
        if (v === null || v === undefined || v === "") return <span className="text-faint">—</span>;
        if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("، ");
        if (typeof v === "boolean") return v ? crm.common.yes : crm.common.no;
        return typeof v === "string" || typeof v === "number" ? String(v) : JSON.stringify(v);
      },
    })),
  ];

  const sorting: SortingState = [{ id: sort.replace(/^-/, ""), desc: sort.startsWith("-") }];
  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    enableSorting: false,
    state: { columnVisibility: visibility, sorting },
    onColumnVisibilityChange: (updater) =>
      changeVisibility(typeof updater === "function" ? updater(visibility) : updater),
  });

  const total = list.data?.total ?? 0;
  const exportQs = toQueryString({ ...filter, sort });
  const hideable = table.getAllLeafColumns().filter((col) => col.getCanHide());
  const labels: Record<string, string> = {
    city: c.city,
    audit_class: c.class,
    fit_score: c.score,
    lifecycle_stage: c.stage,
    owner: c.owner,
    tags: c.tags,
    last_contact: c.lastContact,
    verified: c.verified,
    type: c.type,
    targeting_decision: c.decision,
  };
  const colLabel = (id: string) => labels[id] ?? cfColumns.find((x) => x.id === id)?.field.label_ar ?? id;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={companiesText.title}
        description={companiesText.description}
        className="mb-0"
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/companies/duplicates">
                <Copy aria-hidden />
                {companiesText.duplicates}
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <Download aria-hidden />
                  {companiesText.export}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <a href={`/api/exports/companies.xlsx${exportQs}`} download data-testid="export-xlsx">
                    {companiesText.exportXlsx}
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={`/api/exports/companies.csv${exportQs}`} download data-testid="export-csv">
                    {companiesText.exportCsv}
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              {companiesText.add}
            </Button>
          </>
        }
      />

      <SavedViews entity="company" activeId={viewId} onSelect={applyView} snapshot={snapshot} />

      <DataTableShell
        table={table}
        label={companiesText.gridLabel}
        isLoading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        density={density}
        onDensityChange={setDensity}
        stickyFirstColumn
        maxHeight="calc(100dvh - 330px)"
        skeletonRows={10}
        toolbar={
          <CompanyFilters
            filter={filter}
            onChange={(f) => update(writeFilters(params, f))}
            trailing={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm">
                    <Columns3 aria-hidden />
                    {crm.common.columns}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>{crm.common.showColumns}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {hideable.map((col) => (
                    <DropdownMenuCheckboxItem
                      key={col.id}
                      checked={col.getIsVisible()}
                      onCheckedChange={(v) => col.toggleVisibility(Boolean(v))}
                      onSelect={(e) => e.preventDefault()}
                    >
                      {colLabel(col.id)}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            }
          />
        }
        empty={
          <EmptyState
            compact
            className="border-0"
            icon={Building}
            title={companiesText.empty}
            description={companiesText.emptyHint}
            action={
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                {companiesText.add}
              </Button>
            }
          />
        }
      />
      {list.data ? (
        <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} onPageSizeChange={setSize} />
      ) : null}

      {selectedList.length ? (
        <BulkBar selected={selectedList} onClear={() => setSelected({})} archivedView={Boolean(filter.is_archived)} />
      ) : null}
      <AddCompanyDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}
