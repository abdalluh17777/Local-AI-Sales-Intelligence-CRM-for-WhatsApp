import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { FileText, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";

import { ClassBadge } from "@/components/ClassBadge";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Pager } from "@/features/shared-wa/components/Pager";
import { RelativeTime, SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { Template } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { useTemplates, useUpdateTemplate } from "@/features/templates/api";
import { PurposeChip } from "@/features/templates/components/PurposeChip";
import { tt } from "@/features/templates/i18n";
import { CLASSES, PURPOSES } from "@/features/templates/model";
import { formatNumber, formatPercent } from "@/lib/format";
import { useDebouncedValue, useTableDensity } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

const s = ar.screens.templates;
const t = tt.list;
const PAGE_SIZE = 50;

function ActiveSwitch({ template }: { template: Template }) {
  const update = useUpdateTemplate();
  const checked = update.isPending && update.variables ? Boolean(update.variables.patch.is_active) : template.is_active;
  return (
    <span className="inline-flex items-center gap-2">
      <Switch
        checked={checked}
        disabled={update.isPending}
        aria-label={t.toggleActive(template.name)}
        onCheckedChange={(v) =>
          update.mutate(
            { id: template.id, patch: { is_active: v } },
            { onSuccess: () => toast.success(v ? t.activated : t.deactivated) },
          )
        }
      />
      <span className="text-meta text-muted-foreground">{checked ? t.active : t.inactive}</span>
    </span>
  );
}

const columns: ColumnDef<Template>[] = [
  {
    id: "name",
    header: t.cols.name,
    size: 260,
    cell: ({ row }) => (
      <Link
        to={`/templates/${row.original.id}`}
        className="block max-w-72 truncate font-medium text-foreground hover:underline"
        dir="auto"
        data-testid="template-link"
      >
        {row.original.name}
      </Link>
    ),
  },
  { id: "purpose", header: t.cols.purpose, cell: ({ row }) => <PurposeChip purpose={row.original.purpose} /> },
  { id: "class", header: t.cols.klass, cell: ({ row }) => <ClassBadge value={row.original.audience_class} /> },
  { id: "active", header: t.cols.active, cell: ({ row }) => <ActiveSwitch template={row.original} /> },
  {
    id: "sent",
    header: t.cols.sent,
    cell: ({ row }) => (
      <span className="tabular" data-col="sent">
        {formatNumber(row.original.sent_count)}
      </span>
    ),
  },
  {
    id: "replied",
    header: t.cols.replied,
    cell: ({ row }) => (
      <span className="tabular" data-col="replied">
        {formatNumber(row.original.replied_count)}
      </span>
    ),
  },
  {
    id: "rate",
    header: t.cols.replyRate,
    cell: ({ row }) => (
      <span className="tabular" data-col="rate">
        {formatPercent(row.original.reply_rate)}
      </span>
    ),
  },
  {
    id: "variants",
    header: t.cols.variants,
    cell: ({ row }) => (
      <span className="tabular" data-col="variants">
        {formatNumber(row.original.variants.length)}
      </span>
    ),
  },
  { id: "updated", header: t.cols.updated, cell: ({ row }) => <RelativeTime value={row.original.updated_at} /> },
];

/** القوالب: server-paginated list with purpose/active/search filters (the class filter applies to the current page). */
export default function TemplatesPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const purpose = params.get("purpose");
  const klass = params.get("class");
  const activeParam = params.get("active");
  const active = activeParam === "true" ? true : activeParam === "false" ? false : null;
  const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  const debounced = useDebouncedValue(text, 300);
  const [density, setDensity] = useTableDensity("templates");
  useNewRecordShortcut(() => void navigate("/templates/new"));

  const list = useTemplates({ purpose, is_active: active, q, page, page_size: PAGE_SIZE });

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(params);
    next.delete(key);
    if (value) next.set(key, value);
    if (key !== "page") next.delete("page");
    setParams(next, { replace: true });
  }

  useEffect(() => {
    const term = debounced.trim();
    if (term !== q) setParam("q", term || null);
    // Only the debounced search text drives this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const all = list.data?.items;
  const rows = useMemo(() => (all ?? []).filter((x) => !klass || x.audience_class === klass), [all, klass]);
  const filtered = Boolean(purpose || klass || active !== null || q);

  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (r) => r.id });

  const toolbar = (
    <>
      <div className="relative w-full min-w-0 sm:w-64">
        <Search
          className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchLabel}
          className="h-8 ps-8"
          data-page-search
        />
      </div>
      <SimpleSelect
        size="sm"
        label={t.purposeLabel}
        value={purpose}
        onChange={(v) => setParam("purpose", v)}
        noneLabel={t.purposeAll}
        options={optionsOf(wa.purpose, PURPOSES)}
        className="w-36"
        testId="filter-purpose"
      />
      <SimpleSelect
        size="sm"
        label={`${t.classLabel} (${t.classHint})`}
        value={klass}
        onChange={(v) => setParam("class", v)}
        noneLabel={t.classAll}
        options={CLASSES.map((c) => ({ value: c, label: c }))}
        className="w-32"
        testId="filter-class"
      />
      <SimpleSelect
        size="sm"
        label={t.activeLabel}
        value={activeParam}
        onChange={(v) => setParam("active", v)}
        noneLabel={t.activeAll}
        options={[
          { value: "true", label: t.activeOnly },
          { value: "false", label: t.inactiveOnly },
        ]}
        className="w-40"
        testId="filter-active"
      />
      {filtered ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setText("");
            setParams(new URLSearchParams(), { replace: true });
          }}
        >
          {t.clearFilters}
        </Button>
      ) : null}
    </>
  );

  const empty = filtered ? (
    <EmptyState compact icon={FileText} title={t.emptyFiltered} className="border-0" />
  ) : (
    <EmptyState
      compact
      icon={FileText}
      title={t.empty}
      className="border-0"
      action={
        <Button asChild>
          <Link to="/templates/new">
            <Plus aria-hidden />
            {t.newTemplate}
          </Link>
        </Button>
      }
    />
  );

  return (
    <div className="flex min-w-0 flex-col">
      <PageHeader
        title={s.title}
        description={s.description}
        actions={
          <Button asChild>
            <Link to="/templates/new">
              <Plus aria-hidden />
              {t.newTemplate}
            </Link>
          </Button>
        }
      />
      <DataTableShell
        table={table}
        label={t.tableLabel}
        isLoading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        empty={empty}
        density={density}
        onDensityChange={setDensity}
        toolbar={toolbar}
        stickyFirstColumn
      />
      {klass ? <p className="mt-2 text-meta text-muted-foreground">{t.classHint}</p> : null}
      {list.data && list.data.total > PAGE_SIZE ? (
        <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPageChange={(p) => setParam("page", String(p))} />
      ) : null}
    </div>
  );
}
