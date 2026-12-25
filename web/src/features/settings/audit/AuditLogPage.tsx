import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Eye, FilterX, ScrollText } from "lucide-react";
import { useMemo, useState } from "react";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuditDiff } from "@/features/settings/audit/AuditDiff";
import { AUDIT_ENTITY_TYPES, ta } from "@/features/settings/audit/i18n";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { useAudit, useIsAdmin, useUserOptions } from "@/features/shared-crm/api";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { riyadhDay } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import type { AuditEntry } from "@/features/shared-crm/types";
import { formatDateTime } from "@/lib/format";
import { useDebouncedValue, useTableDensity } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

function AuditLog() {
  const users = useUserOptions();
  const [density, setDensity] = useTableDensity("audit");
  const [entityType, setEntityType] = useState<string | null>(null);
  const [actor, setActor] = useState<string | null>(null);
  const [actionText, setActionText] = useState("");
  const action = useDebouncedValue(actionText.trim(), 300);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [open, setOpen] = useState<AuditEntry | null>(null);

  const audit = useAudit({
    entity_type: entityType ?? undefined,
    actor_user_id: actor ?? undefined,
    action: action || undefined,
    page,
    limit,
  });

  const names = useMemo(() => new Map((users.data ?? []).map((u) => [u.id, u.name])), [users.data]);
  const actorName = (e: AuditEntry) =>
    e.actor_name ?? (e.actor_user_id ? (names.get(e.actor_user_id) ?? e.actor_user_id) : ta.system);

  const loaded = audit.data?.items;
  // GET /api/audit has no date filter: the range applies to the loaded page only (said in the hint).
  const rows = useMemo(() => {
    const items = loaded ?? [];
    if (!from && !to) return items;
    return items.filter((e) => {
      const day = riyadhDay(e.at);
      return (!from || day >= from) && (!to || day <= to);
    });
  }, [loaded, from, to]);

  const columns: ColumnDef<AuditEntry>[] = [
    {
      id: "at",
      header: ta.cols.at,
      cell: ({ row }) => (
        <time dateTime={row.original.at} className="tabular">
          {formatDateTime(row.original.at)}
        </time>
      ),
    },
    { id: "actor", header: ta.cols.actor, cell: ({ row }) => actorName(row.original) },
    { id: "action", header: ta.cols.action, cell: ({ row }) => <Ltr className="font-mono text-meta">{row.original.action}</Ltr> },
    {
      id: "entity_type",
      header: ta.cols.entityType,
      cell: ({ row }) => {
        const t = row.original.entity_type;
        return t ? (crm.entityType[t] ?? t) : <span className="text-faint">{crm.common.none}</span>;
      },
    },
    {
      id: "entity_id",
      header: ta.cols.entityId,
      cell: ({ row }) =>
        row.original.entity_id ? (
          <Ltr className="font-mono text-meta text-muted-foreground">{row.original.entity_id}</Ltr>
        ) : (
          <span className="text-faint">{crm.common.none}</span>
        ),
    },
    {
      id: "details",
      header: () => <span className="sr-only">{ta.cols.details}</span>,
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="sm"
          aria-label={ta.viewChangesLabel(row.original.action, formatDateTime(row.original.at))}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(row.original);
          }}
        >
          <Eye aria-hidden />
          {ta.viewChanges}
        </Button>
      ),
    },
  ];

  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (r) => r.id });

  const filtered = Boolean(entityType || actor || actionText || from || to);
  function clearFilters() {
    setEntityType(null);
    setActor(null);
    setActionText("");
    setFrom("");
    setTo("");
    setPage(1);
  }

  return (
    <>
      <section aria-label={ta.filters.label} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={ta.filters.entityType}>
            {(id) => (
              <SimpleSelect
                id={id}
                value={entityType}
                noneLabel={ta.filters.allTypes}
                onChange={(v) => {
                  setEntityType(v);
                  setPage(1);
                }}
                options={AUDIT_ENTITY_TYPES.map((t) => ({ value: t, label: crm.entityType[t] ?? t }))}
              />
            )}
          </Field>
          <Field label={ta.filters.actor}>
            {(id) => (
              <SimpleSelect
                id={id}
                value={actor}
                noneLabel={ta.filters.allActors}
                onChange={(v) => {
                  setActor(v);
                  setPage(1);
                }}
                options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
              />
            )}
          </Field>
          <Field
            label={ta.filters.action}
            hint={
              <>
                {ta.filters.actionHint} <Ltr className="font-mono">company.*</Ltr> {ta.filters.or}{" "}
                <Ltr className="font-mono">*.delete</Ltr>
              </>
            }
          >
            {(id) => (
              <Input
                id={id}
                dir="ltr"
                value={actionText}
                placeholder={ta.filters.actionPlaceholder}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  setActionText(e.target.value);
                  setPage(1);
                }}
                className="font-mono"
              />
            )}
          </Field>
          <Field label={ta.filters.from}>
            {(id) => <Input id={id} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="tabular" />}
          </Field>
          <Field label={ta.filters.to}>
            {(id) => <Input id={id} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="tabular" />}
          </Field>
          <div className="flex items-end">
            <Button variant="outline" onClick={clearFilters} disabled={!filtered}>
              <FilterX aria-hidden />
              {ta.filters.clear}
            </Button>
          </div>
        </div>
        <p className="text-meta text-muted-foreground">
          {ta.filters.dateHint}
          {(from || to) && loaded ? <span className="ms-2 tabular">{ta.filters.dateShown(rows.length, loaded.length)}</span> : null}
        </p>
      </section>

      <DataTableShell
        table={table}
        label={ta.tableLabel}
        isLoading={audit.isPending}
        error={audit.isError ? audit.error : undefined}
        onRetry={() => void audit.refetch()}
        density={density}
        onDensityChange={setDensity}
        onRowClick={setOpen}
        empty={<EmptyState compact icon={ScrollText} title={ta.empty} description={ta.emptyHint} className="border-0" />}
      />
      {audit.data ? (
        <Pagination
          page={page}
          pageSize={limit}
          total={audit.data.total}
          onPageChange={setPage}
          onPageSizeChange={(s) => {
            setLimit(s);
            setPage(1);
          }}
          sizes={[25, 50, 100, 200]}
        />
      ) : null}
      <AuditDiff entry={open} actorName={open ? actorName(open) : ""} onClose={() => setOpen(null)} />
    </>
  );
}

/** /settings/audit (admin): the audit log with filters, pagination and a before/after viewer per entry. */
export default function AuditLogPage() {
  const isAdmin = useIsAdmin();
  return (
    <section aria-labelledby="audit-title" className="flex flex-col gap-4">
      <title>{`${ta.title} · ${ar.app.name}`}</title>
      <div className="flex flex-col gap-1">
        <h2 id="audit-title" className="text-section font-semibold">
          {ta.title}
        </h2>
        <p className="text-sm text-muted-foreground">{ta.description}</p>
      </div>
      {isAdmin ? <AuditLog /> : <AdminNotice />}
    </section>
  );
}
