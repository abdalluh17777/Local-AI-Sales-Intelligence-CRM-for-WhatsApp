import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Megaphone, Plus, Trash } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { useCampaignLive, useCampaigns, useDeleteCampaign } from "@/features/campaigns/api";
import { FilterChips } from "@/features/campaigns/components/bits";
import { ct } from "@/features/campaigns/i18n";
import { CAMPAIGN_STATUSES, count, EDITABLE_STATUSES, sentCount } from "@/features/campaigns/model";
import { CampaignStatusChip } from "@/features/shared-wa/components/chips";
import { RelativeTime } from "@/features/shared-wa/components/form";
import { Pager } from "@/features/shared-wa/components/Pager";
import { wa } from "@/features/shared-wa/i18n";
import type { Campaign } from "@/features/shared-wa/types";
import { formatDateTime, formatNumber } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

const PAGE_SIZE = 25;
const t = ct.list;
/** The API deletes only campaigns that are not sending (409 campaign_active otherwise: abort first). */
const DELETABLE = new Set(["draft", "review", "aborted", "completed"]);

/** Wizard for drafts under review, monitor for everything launched. */
function targetOf(c: Campaign): string {
  return EDITABLE_STATUSES.includes(c.status) ? `/campaigns/${c.id}/wizard` : `/campaigns/${c.id}`;
}

function Counter({ value, name }: { value: number; name: string }) {
  return (
    <span className={value ? "tabular" : "tabular text-faint"} data-testid={`count-${name}`}>
      {formatNumber(value)}
    </span>
  );
}

/** /campaigns: server-paged list with status chips and live counters (`campaign.progress`). */
export default function CampaignsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const list = useCampaigns({ status: status ? [status] : undefined, page, page_size: PAGE_SIZE });
  const del = useDeleteCampaign();
  const [toDelete, setToDelete] = useState<Campaign | null>(null);
  useCampaignLive();
  useNewRecordShortcut(() => void navigate("/campaigns/new"));

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page");
    setParams(next, { replace: true });
  };

  const columns = useMemo<ColumnDef<Campaign>[]>(
    () => [
      {
        id: "name",
        header: t.col.name,
        cell: ({ row }) => (
          <Link
            to={targetOf(row.original)}
            onClick={(e) => e.stopPropagation()}
            title={EDITABLE_STATUSES.includes(row.original.status) ? t.openWizard(row.original.name) : t.openMonitor(row.original.name)}
            className="font-medium text-foreground hover:underline"
            dir="auto"
          >
            {row.original.name}
          </Link>
        ),
      },
      { id: "status", header: t.col.status, cell: ({ row }) => <CampaignStatusChip status={row.original.status} /> },
      {
        id: "template",
        header: t.col.template,
        cell: ({ row }) => (row.original.template_name ? <span dir="auto">{row.original.template_name}</span> : <span className="text-faint">—</span>),
      },
      {
        id: "window",
        header: t.col.window,
        cell: ({ row }) =>
          row.original.window_start || row.original.window_end ? (
            <span className="flex flex-col text-meta leading-tight tabular">
              <span>{formatDateTime(row.original.window_start)}</span>
              <span className="text-muted-foreground">{formatDateTime(row.original.window_end)}</span>
            </span>
          ) : (
            <span className="text-faint">—</span>
          ),
      },
      { id: "approved", header: t.col.approved, cell: ({ row }) => <Counter name="approved" value={count(row.original.counts, "approved")} /> },
      { id: "scheduled", header: t.col.scheduled, cell: ({ row }) => <Counter name="scheduled" value={count(row.original.counts, "scheduled")} /> },
      { id: "sent", header: t.col.sent, cell: ({ row }) => <Counter name="sent" value={sentCount(row.original.counts)} /> },
      { id: "replied", header: t.col.replied, cell: ({ row }) => <Counter name="replied" value={count(row.original.counts, "replied")} /> },
      { id: "failed", header: t.col.failed, cell: ({ row }) => <Counter name="failed" value={count(row.original.counts, "failed")} /> },
      { id: "launched", header: t.col.launchedAt, cell: ({ row }) => <RelativeTime value={row.original.launched_at} /> },
      {
        id: "actions",
        header: () => <span className="sr-only">{t.col.actions}</span>,
        cell: ({ row }) =>
          DELETABLE.has(row.original.status) ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-bad hover:text-bad"
              onClick={(e) => {
                e.stopPropagation();
                setToDelete(row.original);
              }}
            >
              <Trash aria-hidden />
              {t.delete}
            </Button>
          ) : null,
      },
    ],
    [],
  );

  const data = list.data;
  const table = useReactTable({
    data: data?.items ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (c) => c.id,
    manualPagination: true,
  });

  const newButton = (
    <Button asChild>
      <Link to="/campaigns/new">
        <Plus aria-hidden />
        {t.newCampaign}
      </Link>
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={ar.screens.campaigns.title} description={ar.screens.campaigns.description} actions={newButton} />
      <FilterChips
        label={t.filterLabel}
        value={status}
        onChange={(v) => setParam("status", v)}
        testId="campaign-status-filter"
        options={[{ value: "", label: t.all }, ...CAMPAIGN_STATUSES.map((s) => ({ value: s, label: wa.campaignStatus[s] ?? s }))]}
      />
      <DataTableShell
        table={table}
        label={t.tableLabel}
        isLoading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        onRowClick={(c) => void navigate(targetOf(c))}
        stickyFirstColumn
        empty={
          status ? (
            <EmptyState compact icon={Megaphone} title={t.emptyFiltered} className="border-0" />
          ) : (
            <EmptyState compact icon={Megaphone} title={t.empty} description={t.emptyHint} action={newButton} className="border-0" />
          )
        }
      />
      {data && data.total > PAGE_SIZE ? (
        <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onPageChange={(p) => setParam("page", String(p))} />
      ) : null}
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={toDelete?.status === "draft" ? t.deleteDraftTitle : t.deleteTitle}
        description={toDelete ? (toDelete.status === "draft" ? t.deleteDraftBody(toDelete.name) : t.deleteBody(toDelete.name)) : undefined}
        confirmLabel={t.delete}
        variant="danger"
        onConfirm={async () => {
          if (!toDelete) return;
          await del.mutateAsync(toDelete.id);
          toast.success(t.deleted);
        }}
      />
    </div>
  );
}
