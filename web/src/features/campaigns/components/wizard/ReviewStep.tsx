import { CheckCheck, RotateCcw, Sparkles, Wand2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useApproveAllGreen,
  useColorTotals,
  usePatchRecipient,
  useRecipients,
  useRenderCampaign,
} from "@/features/campaigns/api";
import { ChannelCell, FilterChips, InlineError, Stat } from "@/features/campaigns/components/bits";
import { NextButton, StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { count, reasonText, renderOf } from "@/features/campaigns/model";
import { RecipientStatusChip, TrafficLight } from "@/features/shared-wa/components/chips";
import { Panel } from "@/features/shared-wa/components/form";
import { Pager } from "@/features/shared-wa/components/Pager";
import { wa } from "@/features/shared-wa/i18n";
import type { Campaign, Recipient, RenderOut } from "@/features/shared-wa/types";
import { preflightReasons } from "@/features/shared-wa/utils";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

const r = ct.review;
const PAGE_SIZE = 20;

const STATUS_FILTERS: Record<string, string[] | undefined> = {
  review: ["pending", "approved"],
  pending: ["pending"],
  approved: ["approved"],
  excluded: ["excluded"],
  all: undefined,
};

/** Step 5: render + pre-flight, then the review grid (colour filter, inline edit, exclude, approve). */
export function ReviewStep({ campaign, onBack, onNext }: { campaign: Campaign; onBack: () => void; onNext: () => void }) {
  const render = useRenderCampaign(campaign.id);
  const approveGreen = useApproveAllGreen(campaign.id);
  const [statusKey, setStatusKey] = useState("review");
  const [color, setColor] = useState("");
  const [page, setPage] = useState(1);
  const rendered = Boolean(renderOf(campaign)) || campaign.status === "review" || Boolean(render.data);
  const ready = rendered && !render.isPending;
  const status = STATUS_FILTERS[statusKey];
  const totals = useColorTotals(campaign.id, status, ready);
  const rows = useRecipients(campaign.id, { status, color: color ? [color] : undefined, page, page_size: PAGE_SIZE }, { enabled: ready });
  const showSkeleton = useDelayedFlag(rows.isPending && ready);
  const last: RenderOut | undefined = render.data;
  const summary = last ?? renderOf(campaign);
  const counts = campaign.counts;

  return (
    <StepFrame
      n={5}
      title={r.title}
      description={r.description}
      testId="step-review"
      onBack={onBack}
      next={<NextButton disabled={!ready} onClick={onNext} testId="wizard-next" />}
    >
      <Panel
        title={r.render}
        description={r.renderHint}
        actions={
          <Button type="button" variant={rendered ? "outline" : "default"} onClick={() => render.mutate()} disabled={render.isPending} data-testid="render-button">
            <Wand2 aria-hidden />
            {render.isPending ? r.rendering : rendered ? r.rerender : r.render}
          </Button>
        }
      >
        {render.isPending ? (
          <div role="status" aria-live="polite" data-testid="render-progress" className="flex flex-col gap-2">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Sparkles className="size-4 text-brand" aria-hidden />
              {r.rendering}
            </p>
            <div role="progressbar" aria-label={r.rendering} className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div className="h-full w-full animate-pulse rounded-full bg-primary/70 motion-reduce:animate-none" />
            </div>
            <p className="text-meta text-muted-foreground tabular" data-testid="render-live-counts">
              {wa.recipientStatus.approved} {formatNumber(count(counts, "approved"))} · {wa.recipientStatus.pending}{" "}
              {formatNumber(count(counts, "pending"))} · {wa.recipientStatus.excluded} {formatNumber(count(counts, "excluded"))}
            </p>
          </div>
        ) : summary ? (
          <p className="text-sm tabular" data-testid="render-summary">
            {r.renderedCounts(summary.green ?? 0, summary.yellow ?? 0, summary.red ?? 0).replace(/\d+/g, (d) => formatNumber(Number(d)))}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{r.notRendered}</p>
        )}
        <InlineError error={render.error} className="mt-2" />
      </Panel>

      {ready ? (
        <>
          <div className="grid grid-cols-3 gap-3" aria-label={r.statusCounts} role="group">
            <Stat label={wa.recipientStatus.pending ?? ""} value={formatNumber(count(counts, "pending"))} testId="count-pending" />
            <Stat label={wa.recipientStatus.approved ?? ""} value={formatNumber(count(counts, "approved"))} testId="count-approved" />
            <Stat label={wa.recipientStatus.excluded ?? ""} value={formatNumber(count(counts, "excluded"))} testId="count-excluded" />
          </div>

          <div className="flex flex-col gap-2 rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
              <div className="flex min-w-0 flex-col gap-2">
                <FilterChips
                  label={r.colorFilter}
                  value={color}
                  testId="color-filter"
                  onChange={(v) => {
                    setColor(v);
                    setPage(1);
                  }}
                  options={[
                    { value: "", label: r.allColors },
                    ...(["green", "yellow", "red"] as const).map((c) => ({
                      value: c,
                      label: wa.color[c] ?? c,
                      count: totals[c],
                      marker: <StatusDot tone={c === "green" ? "ok" : c === "yellow" ? "warn" : "bad"} label={wa.color[c] ?? c} />,
                    })),
                  ]}
                />
                <FilterChips
                  label={r.statusFilter}
                  value={statusKey}
                  testId="review-status-filter"
                  onChange={(v) => {
                    setStatusKey(v);
                    setPage(1);
                  }}
                  options={[
                    { value: "review", label: r.toReview },
                    { value: "pending", label: wa.recipientStatus.pending ?? "" },
                    { value: "approved", label: wa.recipientStatus.approved ?? "" },
                    { value: "excluded", label: wa.recipientStatus.excluded ?? "" },
                    { value: "all", label: r.allStatuses },
                  ]}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={approveGreen.isPending || !totals.green}
                onClick={() => approveGreen.mutate(undefined, { onSuccess: (res) => toast.success(r.approvedGreen(res.approved)) })}
                data-testid="approve-all-green"
              >
                <CheckCheck aria-hidden />
                {r.approveGreen}
              </Button>
            </div>

            <div className="relative overflow-x-auto">
              <table role="table" aria-label={r.gridLabel} aria-busy={rows.isFetching || undefined} className="w-full border-collapse text-sm max-md:block">
                <thead className="max-md:hidden">
                  <tr>
                    {[r.col.recipient, r.col.channel, r.col.color, r.col.text, r.col.status, r.col.actions].map((h) => (
                      <th key={h} scope="col" className="h-10 border-b bg-surface-2 px-3 text-start text-meta font-semibold whitespace-nowrap text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="max-md:block">
                  {rows.isPending ? (
                    showSkeleton ? (
                      Array.from({ length: 4 }, (_, i) => (
                        <tr key={i} className="border-b">
                          <td colSpan={6} className="p-3">
                            <Skeleton className="h-16 w-full" />
                          </td>
                        </tr>
                      ))
                    ) : null
                  ) : rows.isError ? (
                    <tr>
                      <td colSpan={6} className="p-3">
                        <InlineError error={rows.error} />
                      </td>
                    </tr>
                  ) : rows.data.items.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-3">
                        <EmptyState compact title={r.empty} className="border-0" />
                      </td>
                    </tr>
                  ) : (
                    rows.data.items.map((row) => <ReviewRow key={`${row.id}:${row.updated_at}:${row.status}`} row={row} campaignId={campaign.id} />)
                  )}
                </tbody>
              </table>
            </div>
            {rows.data && rows.data.total > PAGE_SIZE ? (
              <Pager className="px-3" page={page} pageSize={PAGE_SIZE} total={rows.data.total} onPageChange={setPage} />
            ) : null}
          </div>
        </>
      ) : null}
    </StepFrame>
  );
}

function ReviewRow({ row, campaignId }: { row: Recipient; campaignId: string }) {
  const patch = usePatchRecipient(campaignId);
  const [text, setText] = useState(row.rendered_text ?? "");
  const [error, setError] = useState<string | null>(null);
  const dirty = text.trim() !== (row.rendered_text ?? "").trim();
  const red = row.color === "red";
  const edited = Boolean((row.render)?.edited);
  const company = row.company_name ?? "—";

  const send = (body: { rendered_text?: string; status?: "approved" | "excluded" | "pending" }) => {
    setError(null);
    patch.mutate({ rid: row.id, ...body }, { onError: (err) => setError(errorMessage(err)) });
  };

  const approveButton = (
    <Button type="button" size="sm" disabled={red || patch.isPending || dirty} onClick={() => send({ status: "approved" })}>
      {r.approve}
    </Button>
  );

  return (
    <tr
      role="row"
      data-testid="review-row"
      data-recipient={row.id}
      data-color={row.color ?? ""}
      data-status={row.status}
      className="border-b align-top last:border-0 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-2 max-md:p-3"
    >
      <td role="cell" className="min-w-40 px-3 py-2 max-md:min-w-0 max-md:basis-full max-md:p-0">
        <p className="font-medium" dir="auto">
          {company}
        </p>
        <p className="text-meta text-muted-foreground" dir="auto">
          {row.contact_name ?? "—"}
        </p>
        <p className="mt-1 flex flex-wrap gap-1 text-meta text-muted-foreground">
          {row.variant_label ? <span className="rounded-sm bg-surface-2 px-1.5">{r.variant(row.variant_label)}</span> : null}
          {edited ? <span className="rounded-sm bg-info-soft px-1.5 text-info">{r.edited}</span> : null}
        </p>
      </td>
      <td role="cell" className="px-3 py-2 whitespace-nowrap max-md:p-0">
        <ChannelCell phone={row.phone} waExists={row.wa_exists} />
      </td>
      <td role="cell" className="px-3 py-2 whitespace-nowrap max-md:p-0">
        <TrafficLight color={row.color} reasons={preflightReasons(row.preflight)} describe={reasonText} />
      </td>
      <td role="cell" className="min-w-72 px-3 py-2 max-md:order-1 max-md:min-w-0 max-md:basis-full max-md:p-0">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          dir="auto"
          rows={3}
          aria-label={r.textLabel(company)}
          disabled={row.status === "excluded" || patch.isPending}
          className="min-h-20 text-sm leading-relaxed"
        />
        {dirty ? (
          <div className="mt-1.5 flex gap-2">
            <Button type="button" size="sm" onClick={() => send({ rendered_text: text })} disabled={patch.isPending || !text.trim()}>
              {patch.isPending ? r.savingText : r.saveText}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setText(row.rendered_text ?? "")}>
              {r.revert}
            </Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-1.5 text-meta text-bad">
            {error}
          </p>
        ) : null}
      </td>
      <td role="cell" className="px-3 py-2 whitespace-nowrap max-md:p-0">
        <RecipientStatusChip status={row.status} />
      </td>
      <td role="cell" className="px-3 py-2 max-md:order-2 max-md:basis-full max-md:p-0">
        <div className="flex flex-wrap gap-1.5">
          {row.status === "pending" ? (
            red ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {approveButton}
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">{r.redBlocked}</TooltipContent>
              </Tooltip>
            ) : (
              approveButton
            )
          ) : null}
          {row.status === "approved" || row.status === "excluded" ? (
            <Button type="button" size="sm" variant="outline" disabled={patch.isPending} onClick={() => send({ status: "pending" })}>
              <RotateCcw aria-hidden />
              {r.restore}
            </Button>
          ) : null}
          {row.status !== "excluded" ? (
            <Button type="button" size="sm" variant="ghost" className="text-bad hover:text-bad" disabled={patch.isPending} onClick={() => send({ status: "excluded" })}>
              {r.exclude}
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  );
}
