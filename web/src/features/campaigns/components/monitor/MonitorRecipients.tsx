import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { MessagesSquare } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { useRecipients } from "@/features/campaigns/api";
import { ChannelCell, FilterChips, ReasonChips } from "@/features/campaigns/components/bits";
import { ct } from "@/features/campaigns/i18n";
import { MessageTicks, RecipientStatusChip } from "@/features/shared-wa/components/chips";
import { Pager } from "@/features/shared-wa/components/Pager";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Recipient } from "@/features/shared-wa/types";
import { formatDateTime } from "@/lib/format";

const m = ct.monitor;
const PAGE_SIZE = 25;

/** `reply_text` of a recipient (the customer's reply), when the API includes it. */
function replyTextOf(r: Recipient): string | null {
  const v = (r as Recipient & { reply_text?: unknown }).reply_text;
  return typeof v === "string" && v.trim() ? v : null;
}

const FILTERS: Record<string, string[] | undefined> = {
  "": undefined,
  scheduled: ["scheduled", "approved"],
  sent: ["sent", "delivered", "read"],
  replied: ["replied"],
  failed: ["failed", "opted_out", "skipped"],
  excluded: ["excluded"],
};

/** Server-paged recipients with live message ticks; replies are read in the inbox (no reply snippet in the API). */
export function MonitorRecipients({ campaignId, live }: { campaignId: string; live: boolean }) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const recipients = useRecipients(
    campaignId,
    { status: FILTERS[filter], page, page_size: PAGE_SIZE },
    { refetchInterval: live ? 15_000 : undefined },
  );
  const columns = useMemo<ColumnDef<Recipient>[]>(
    () => [
      { id: "company", header: m.col.company, cell: ({ row }) => <span dir="auto" className="font-medium">{row.original.company_name ?? "—"}</span> },
      { id: "contact", header: m.col.contact, cell: ({ row }) => <span dir="auto">{row.original.contact_name ?? "—"}</span> },
      { id: "channel", header: m.col.channel, cell: ({ row }) => <ChannelCell phone={row.original.phone} waExists={row.original.wa_exists} /> },
      { id: "status", header: m.col.status, cell: ({ row }) => <RecipientStatusChip status={row.original.status} /> },
      { id: "reason", header: m.col.reason, cell: ({ row }) => <ReasonChips preflight={row.original.preflight} /> },
      {
        id: "reply",
        header: m.col.reply,
        cell: ({ row }) => {
          const reply = replyTextOf(row.original);
          return reply ? (
            <span className="line-clamp-2 max-w-64 text-sm whitespace-normal" dir="auto" title={reply} data-testid="recipient-reply">
              {reply}
            </span>
          ) : (
            <span className="text-faint">—</span>
          );
        },
      },
      {
        id: "message",
        header: m.col.message,
        cell: ({ row }) =>
          row.original.message_status ? (
            <span className="inline-flex items-center gap-1.5 text-meta" data-message-status={row.original.message_status}>
              <MessageTicks status={row.original.message_status} />
              {labelOf(wa.messageStatus, row.original.message_status)}
            </span>
          ) : (
            <span className="text-faint">—</span>
          ),
      },
      { id: "sendAt", header: m.col.sendAt, cell: ({ row }) => <span className="tabular">{formatDateTime(row.original.send_at)}</span> },
      {
        id: "conversation",
        header: m.col.conversation,
        cell: ({ row }) =>
          row.original.company_id && row.original.message_id ? (
            <Link
              to={`/inbox?company_id=${encodeURIComponent(row.original.company_id)}`}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              <MessagesSquare className="size-4" aria-hidden />
              {m.openInbox}
            </Link>
          ) : (
            <span className="text-faint">—</span>
          ),
      },
    ],
    [],
  );
  const table = useReactTable({
    data: recipients.data?.items ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => r.id,
    manualPagination: true,
  });
  return (
    <section className="flex flex-col gap-2" aria-labelledby="monitor-recipients-title">
      <div>
        <h2 id="monitor-recipients-title" className="text-title font-semibold">
          {m.recipients}
        </h2>
        <p className="text-meta text-muted-foreground">{m.recipientsHint}</p>
      </div>
      <DataTableShell
        table={table}
        label={m.recipients}
        isLoading={recipients.isPending}
        error={recipients.isError ? recipients.error : undefined}
        onRetry={() => void recipients.refetch()}
        toolbar={
          <FilterChips
            label={m.statusFilter}
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setPage(1);
            }}
            testId="monitor-recipient-filter"
            options={[
              { value: "", label: ct.audience.filterAll },
              { value: "scheduled", label: wa.recipientStatus.scheduled ?? "" },
              { value: "sent", label: wa.recipientStatus.sent ?? "" },
              { value: "replied", label: wa.recipientStatus.replied ?? "" },
              { value: "failed", label: wa.recipientStatus.failed ?? "" },
              { value: "excluded", label: wa.recipientStatus.excluded ?? "" },
            ]}
          />
        }
        empty={<EmptyState compact title={ct.review.empty} className="border-0" />}
      />
      {recipients.data && recipients.data.total > PAGE_SIZE ? (
        <Pager page={page} pageSize={PAGE_SIZE} total={recipients.data.total} onPageChange={setPage} />
      ) : null}
    </section>
  );
}
