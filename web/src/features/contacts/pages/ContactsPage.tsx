import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  CircleCheck,
  Contact as ContactIcon,
  Download,
  Plus,
  Search,
  ShieldCheck,
  Star,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Ltr } from "@/components/Ltr";
import { PageHeader } from "@/components/PageHeader";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useBulkVerify, useContacts, type ContactFilter } from "@/features/contacts/api";
import { ContactDrawer } from "@/features/contacts/components/ContactDrawer";
import { contactsText } from "@/features/contacts/i18n";
import { isUnavailable } from "@/features/shared-crm/api";
import { CHANNEL_ICONS, channelDisplay, isPhoneKind, sortChannels } from "@/features/shared-crm/channels";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { MultiSelect } from "@/features/shared-crm/components/MultiSelect";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { CompanyPicker } from "@/features/shared-crm/components/Pickers";
import { toQueryString } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import type { Contact } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { useDebouncedValue, useTableDensity } from "@/lib/hooks";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

const t = contactsText;
const CONSENTS = ["unknown", "implied_b2b", "opted_out"];

function readFilter(p: URLSearchParams): ContactFilter {
  const f: ContactFilter = {};
  const q = p.get("q");
  if (q) f.q = q;
  const company = p.get("company_id");
  if (company) f.company_id = company;
  const dm = p.get("is_decision_maker");
  if (dm === "true" || dm === "false") f.is_decision_maker = dm === "true";
  const consent = p.getAll("consent_status").filter(Boolean);
  if (consent.length) f.consent_status = consent;
  const wa = p.get("has_whatsapp");
  if (wa === "true" || wa === "false") f.has_whatsapp = wa === "true";
  return f;
}

function SortHeader({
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

function ChannelChips({ contact }: { contact: Contact }) {
  const channels = sortChannels(contact.channels ?? []);
  if (!channels.length) return <span className="text-faint">—</span>;
  return (
    <span className="flex items-center gap-1.5">
      {channels.slice(0, 3).map((ch) => {
        const Icon = CHANNEL_ICONS[ch.kind] ?? ContactIcon;
        return (
          <span
            key={ch.id}
            className={cn(
              "inline-flex items-center gap-1 rounded-sm border bg-surface-2 px-1.5 py-0.5 text-meta",
              ch.wa_exists && "border-ok/40",
            )}
            title={crm.channelKind[ch.kind] ?? ch.kind}
          >
            <Icon className="size-3.5 text-muted-foreground" aria-hidden />
            <span className="sr-only">{crm.channelKind[ch.kind] ?? ch.kind}</span>
            <Ltr className="tabular">{channelDisplay(ch)}</Ltr>
            {ch.wa_exists ? (
              <>
                <CircleCheck className="size-3.5 text-ok" aria-hidden />
                <span className="sr-only">{crm.channels.onWhatsapp}</span>
              </>
            ) : null}
          </span>
        );
      })}
      {channels.length > 3 ? (
        <Ltr className="text-meta text-muted-foreground">+{formatNumber(channels.length - 3)}</Ltr>
      ) : null}
    </span>
  );
}

/** جهات الاتصال: server-side grid, filters in the URL, quick-add drawer with the paste box, bulk WhatsApp check. */
export default function ContactsPage() {
  useCrmLiveRefresh();
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => readFilter(params), [params]);
  const sort = params.get("sort") ?? "full_name";
  const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const pageSize = Number(params.get("size") ?? 50) || 50;
  const openId = params.get("contact");
  const list = useContacts({ ...filter, sort, page, page_size: pageSize });
  const verify = useBulkVerify();
  const [density, setDensity] = useTableDensity("contacts");
  const [selected, setSelected] = useState<Record<string, Contact>>({});
  const [adding, setAdding] = useState(false);
  const [companyLabel, setCompanyLabel] = useState<string | null>(null);
  const [text, setText] = useState(filter.q ?? "");
  const debounced = useDebouncedValue(text, 300);
  useNewRecordShortcut(() => setAdding(true));

  function update(mutate: (next: URLSearchParams) => void, resetPage = true) {
    const next = new URLSearchParams(params);
    mutate(next);
    if (resetPage) next.delete("page");
    setParams(next, { replace: true });
  }
  const setParam = (key: string, value: string | null) =>
    update((n) => {
      n.delete(key);
      if (value !== null && value !== "") n.set(key, value);
    });

  useEffect(() => {
    const q = debounced.trim();
    if ((filter.q ?? "") !== q) setParam("q", q || null);
    // Only the debounced text drives this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const rows = list.data?.items ?? [];
  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected[id]);
  const someOnPage = pageIds.some((id) => selected[id]);
  const selectedList = Object.values(selected);
  const mobileIds = selectedList.flatMap((c) =>
    (c.channels ?? []).filter((ch) => isPhoneKind(ch.kind)).map((ch) => ch.id),
  );
  const hasFilters = Object.keys(filter).length > 0;

  function runVerify() {
    if (!mobileIds.length) {
      toast(t.bulk.noMobiles);
      return;
    }
    verify.mutate(mobileIds, {
      onSuccess: (res) => toast.success(t.bulk.verified(res.exists, res.checked)),
      onError: (err) => toast.error(isUnavailable(err) ? crm.common.gatewayUnavailable : errorMessage(err)),
    });
  }

  const columns: ColumnDef<Contact>[] = [
    {
      id: "full_name",
      size: 240,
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
          <SortHeader
            label={t.columns.name}
            field="full_name"
            sort={sort}
            onSort={(s) => update((n) => n.set("sort", s))}
          />
        </span>
      ),
      cell: ({ row }) => {
        const c = row.original;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <Checkbox
              checked={Boolean(selected[c.id])}
              onCheckedChange={(v) =>
                setSelected((old) => {
                  const next = { ...old };
                  if (v === true) next[c.id] = c;
                  else delete next[c.id];
                  return next;
                })
              }
              aria-label={crm.common.selectRow(c.full_name)}
            />
            <button
              type="button"
              className="max-w-56 truncate text-start font-medium hover:underline"
              dir="auto"
              onClick={() => setParam("contact", c.id)}
            >
              {c.full_name}
            </button>
          </span>
        );
      },
    },
    { id: "role", header: t.columns.role, cell: ({ row }) => <span dir="auto">{row.original.role ?? "—"}</span> },
    {
      id: "company",
      header: t.columns.company,
      cell: ({ row }) =>
        row.original.company_id ? (
          <Link
            to={`/companies/${row.original.company_id}`}
            className="block max-w-56 truncate hover:underline"
            dir="auto"
          >
            {row.original.company_name ?? crm.common.company}
          </Link>
        ) : (
          <span className="text-faint">—</span>
        ),
    },
    { id: "channels", header: t.columns.channels, cell: ({ row }) => <ChannelChips contact={row.original} /> },
    {
      id: "dm",
      header: t.columns.decisionMaker,
      cell: ({ row }) =>
        row.original.is_decision_maker ? (
          <StatusChip tone="info" icon={Star} label={crm.common.yes} />
        ) : (
          <span className="text-muted-foreground">{crm.common.no}</span>
        ),
    },
    {
      id: "consent_status",
      header: () => (
        <SortHeader
          label={t.columns.consent}
          field="consent_status"
          sort={sort}
          onSort={(s) => update((n) => n.set("sort", s))}
        />
      ),
      cell: ({ row }) => {
        const s = row.original.consent_status;
        return (
          <StatusChip
            tone={s === "opted_out" ? "bad" : s === "implied_b2b" ? "ok" : "neutral"}
            label={crm.consent[s] ?? s}
          />
        );
      },
    },
  ];

  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    enableSorting: false,
  });

  const exportQs = toQueryString({ ...filter });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t.title}
        description={t.description}
        className="mb-0"
        actions={
          <>
            <Button variant="outline" asChild>
              <a href={`/api/exports/contacts.xlsx${exportQs}`} download data-testid="export-contacts">
                <Download aria-hidden />
                {t.bulk.export}
              </a>
            </Button>
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              {t.add}
            </Button>
          </>
        }
      />

      <DataTableShell
        table={table}
        label={t.gridLabel}
        isLoading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        density={density}
        onDensityChange={setDensity}
        stickyFirstColumn
        maxHeight="calc(100dvh - 300px)"
        skeletonRows={10}
        toolbar={
          <div className="flex flex-wrap items-center gap-2" data-testid="contact-filters">
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                data-page-search
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t.searchPlaceholder}
                aria-label={t.searchLabel}
                className="h-8 ps-8 bidi-auto"
              />
            </div>
            <CompanyPicker
              className="w-56"
              value={filter.company_id ?? null}
              valueLabel={companyLabel}
              ariaLabel={t.filters.company}
              placeholder={t.filters.companyAll}
              onChange={(id, label) => {
                setCompanyLabel(label);
                setParam("company_id", id);
              }}
            />
            <SimpleSelect
              size="sm"
              className="h-8 w-44"
              label={t.filters.decisionMaker}
              value={filter.is_decision_maker === undefined ? null : String(filter.is_decision_maker)}
              onChange={(v) => setParam("is_decision_maker", v)}
              noneLabel={t.filters.dmAll}
              options={[
                { value: "true", label: t.filters.dmYes },
                { value: "false", label: t.filters.dmNo },
              ]}
            />
            <MultiSelect
              label={t.filters.consent}
              options={CONSENTS.map((c) => ({ value: c, label: crm.consent[c] ?? c }))}
              value={filter.consent_status ?? []}
              onChange={(v) =>
                update((n) => {
                  n.delete("consent_status");
                  v.forEach((x) => n.append("consent_status", x));
                })
              }
            />
            <SimpleSelect
              size="sm"
              className="h-8 w-40"
              label={t.filters.whatsapp}
              value={filter.has_whatsapp === undefined ? null : String(filter.has_whatsapp)}
              onChange={(v) => setParam("has_whatsapp", v)}
              noneLabel={t.filters.waAll}
              options={[
                { value: "true", label: t.filters.waYes },
                { value: "false", label: t.filters.waNo },
              ]}
            />
            {hasFilters ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setText("");
                  setCompanyLabel(null);
                  update((n) => {
                    for (const k of ["q", "company_id", "is_decision_maker", "consent_status", "has_whatsapp"])
                      n.delete(k);
                  });
                }}
              >
                <X aria-hidden />
                {t.filters.clear}
              </Button>
            ) : null}
          </div>
        }
        empty={<EmptyState compact className="border-0" icon={ContactIcon} title={t.empty} description={t.emptyHint} />}
      />
      {list.data ? (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={list.data.total}
          onPageChange={(p) => update((n) => (p <= 1 ? n.delete("page") : n.set("page", String(p))), false)}
          onPageSizeChange={(s) => update((n) => n.set("size", String(s)))}
        />
      ) : null}

      {selectedList.length ? (
        <div
          role="region"
          aria-label={t.bulk.bar}
          data-testid="contacts-bulk-bar"
          className="sticky bottom-4 z-30 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 shadow-pop"
        >
          <span className="px-1 text-sm font-semibold tabular">{crm.common.selected(selectedList.length)}</span>
          <Button variant="outline" size="sm" onClick={runVerify} disabled={verify.isPending}>
            <ShieldCheck aria-hidden />
            {verify.isPending ? t.bulk.verifying : t.bulk.verify}
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={() => setSelected({})} aria-label={crm.common.clearSelection}>
            <X aria-hidden />
          </Button>
        </div>
      ) : null}

      <ContactDrawer open={adding} onOpenChange={setAdding} />
      <ContactDrawer open={Boolean(openId)} onOpenChange={(o) => !o && setParam("contact", null)} contactId={openId} />
    </div>
  );
}
