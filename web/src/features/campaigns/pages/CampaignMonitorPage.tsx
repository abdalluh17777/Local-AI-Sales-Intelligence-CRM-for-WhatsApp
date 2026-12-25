import { ArrowRight, CircleAlert, Megaphone, Pause, Play, Send, Settings2, ShieldAlert, XCircle } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useAbortCampaign,
  useCampaign,
  useCampaignLive,
  useCampaignMonitor,
  usePauseCampaign,
  useResumeCampaign,
  useSendNextNow,
} from "@/features/campaigns/api";
import { InlineError, Notice } from "@/features/campaigns/components/bits";
import { MonitorRecipients } from "@/features/campaigns/components/monitor/MonitorRecipients";
import { AccountsPanel, LogList, NextSends, ProgressBars, TimelineChart } from "@/features/campaigns/components/monitor/MonitorParts";
import { ResultsTab } from "@/features/campaigns/components/monitor/ResultsTab";
import { ct } from "@/features/campaigns/i18n";
import { count, EDITABLE_STATUSES } from "@/features/campaigns/model";
import { CampaignStatusChip } from "@/features/shared-wa/components/chips";
import { UnavailableCard } from "@/features/shared-wa/components/form";
import { isUnavailable } from "@/features/shared-wa/api";
import type { SendNowOut } from "@/features/shared-wa/types";
import { isApiError } from "@/lib/api/client";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

const m = ct.monitor;

/** /campaigns/:id — live monitor (progress, timeline, next sends, accounts, recipients, log) and results. */
export default function CampaignMonitorPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "results" ? "results" : "monitor";
  const campaign = useCampaign(id);
  const c = campaign.data;
  const status = c?.status ?? "";
  const live = status === "running";
  const monitor = useCampaignMonitor(id, live);
  useCampaignLive(id);
  const pause = usePauseCampaign(id);
  const resume = useResumeCampaign(id);
  const abort = useAbortCampaign(id);
  const sendNext = useSendNextNow(id);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const [sendResult, setSendResult] = useState<SendNowOut | null>(null);
  const showSkeleton = useDelayedFlag(campaign.isPending);

  const back = (
    <Button asChild variant="outline">
      <Link to="/campaigns">
        <ArrowRight aria-hidden />
        {ct.wizard.backToList}
      </Link>
    </Button>
  );

  if (campaign.isPending) {
    return (
      <div>
        <PageHeader title={ar.screens.campaigns.title} actions={back} />
        {showSkeleton ? <Skeleton className="h-96 w-full" /> : null}
      </div>
    );
  }
  if (campaign.isError || !c) {
    return (
      <div>
        <PageHeader title={ar.screens.campaigns.title} actions={back} />
        {isApiError(campaign.error) && campaign.error.status === 404 ? (
          <EmptyState icon={Megaphone} title={ct.wizard.notFound} action={back} />
        ) : (
          <ErrorState error={campaign.error} onRetry={() => void campaign.refetch()} />
        )}
      </div>
    );
  }

  const mon = monitor.data;
  const counts = mon?.counts ?? c.counts;
  const stats = c.stats_json as Record<string, unknown>;
  const pauseReason = mon?.pause_reason_ar ?? (typeof stats.pause_reason_ar === "string" ? stats.pause_reason_ar : null);
  const editable = EDITABLE_STATUSES.includes(status);

  // The wrapper's max width keeps PageHeader's non-shrinking actions box inside a 390 px screen (buttons wrap).
  const actions = (
    <div className="flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2">
      {editable ? (
        <Button asChild>
          <Link to={`/campaigns/${c.id}/wizard`}>
            <Settings2 aria-hidden />
            {m.continueSetup}
          </Link>
        </Button>
      ) : null}
      {status === "running" ? (
        <>
          <Button
            type="button"
            variant="outline"
            disabled={sendNext.isPending}
            onClick={() => {
              setSendResult(null);
              sendNext.mutate(undefined, { onSuccess: setSendResult });
            }}
            data-testid="send-next"
          >
            <Send aria-hidden />
            {sendNext.isPending ? m.sending : m.sendNext}
          </Button>
          <Button type="button" variant="outline" disabled={pause.isPending} onClick={() => pause.mutate(undefined, { onSuccess: () => toast.success(m.paused) })}>
            <Pause aria-hidden />
            {m.pause}
          </Button>
        </>
      ) : null}
      {status === "paused" ? (
        <Button type="button" disabled={resume.isPending} onClick={() => resume.mutate(undefined, { onSuccess: (r) => toast.success(m.resumed(r.replanned)) })}>
          <Play aria-hidden />
          {m.resume}
        </Button>
      ) : null}
      {status === "running" || status === "paused" || status === "scheduled" ? (
        <Button type="button" variant="ghost" className="text-bad hover:text-bad" onClick={() => setConfirmAbort(true)}>
          <XCircle aria-hidden />
          {m.abort}
        </Button>
      ) : null}
      {back}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={c.name}
        description={
          <span className="flex flex-wrap items-center gap-2" data-testid="campaign-status">
            <CampaignStatusChip status={status} />
            {c.template_name ? <span dir="auto">{c.template_name}</span> : null}
            {c.launched_at ? <span className="tabular">· {formatDateTime(c.launched_at)}</span> : null}
          </span>
        }
        actions={actions}
        className="mb-0"
      />

      {status === "paused" ? (
        <Notice tone="warn" testId="pause-banner" icon={<Pause className="size-5 text-warn" aria-hidden />} title={m.pausedBanner}>
          {pauseReason ? m.pauseReason(pauseReason) : null}
        </Notice>
      ) : null}
      {mon?.kill_switch ? <Notice tone="bad" icon={<ShieldAlert className="size-5 text-bad" aria-hidden />} title={m.killSwitch} /> : null}
      {sendResult ? <SendResultCard result={sendResult} onClose={() => setSendResult(null)} /> : null}
      <InlineError error={sendNext.error} testId="send-next-error" />

      <Tabs
        value={tab}
        onValueChange={(v) => {
          const next = new URLSearchParams(params);
          if (v === "results") next.set("tab", "results");
          else next.delete("tab");
          setParams(next, { replace: true });
        }}
        dir="rtl"
      >
        <TabsList aria-label={m.tabsLabel}>
          <TabsTrigger value="monitor">{m.tabs.monitor}</TabsTrigger>
          <TabsTrigger value="results" disabled={editable}>
            {m.tabs.results}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="monitor" className="mt-4 flex flex-col gap-4">
          {monitor.isError && !isUnavailable(monitor.error) ? <InlineError error={monitor.error} /> : null}
          {monitor.isError && isUnavailable(monitor.error) ? <UnavailableCard /> : null}
          <ProgressBars counts={counts} />
          {mon ? (
            <>
              <p className="text-sm text-muted-foreground tabular" data-testid="remaining">
                {m.remaining(mon.remaining).replace(/\d+/g, (d) => formatNumber(Number(d)))}
                {count(counts, "failed") ? (
                  <span className="ms-3 inline-flex items-center gap-1 text-bad">
                    <CircleAlert className="size-4" aria-hidden />
                    {ct.results.stages.failed} {formatNumber(count(counts, "failed"))}
                  </span>
                ) : null}
              </p>
              <TimelineChart points={mon.timeline} />
              <div className="grid gap-4 lg:grid-cols-2">
                <NextSends items={mon.next_sends} accounts={mon.accounts} />
                <AccountsPanel accounts={mon.accounts} />
              </div>
            </>
          ) : monitor.isPending ? (
            <Skeleton className="h-72 w-full" />
          ) : null}
          <MonitorRecipients campaignId={c.id} live={live} />
          {mon ? <LogList items={mon.recent} /> : null}
        </TabsContent>
        <TabsContent value="results" className="mt-4">
          {tab === "results" ? <ResultsTab campaignId={c.id} /> : null}
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmAbort}
        onOpenChange={setConfirmAbort}
        title={m.abortTitle}
        description={m.abortBody}
        confirmLabel={m.abortConfirm}
        variant="danger"
        onConfirm={async () => {
          await abort.mutateAsync();
          toast.success(m.aborted);
        }}
      />
    </div>
  );
}

function SendResultCard({ result, onClose }: { result: SendNowOut; onClose: () => void }) {
  const ok = result.sent === true && !result.unknown_delivery;
  const tone = ok ? "ok" : result.unknown_delivery ? "warn" : "bad";
  const title = ok ? m.sentNow : result.unknown_delivery ? m.unknownDelivery : m.sendFailed(result.error ?? "—");
  return (
    <Notice
      tone={tone}
      testId="send-result"
      icon={<Send className={tone === "ok" ? "size-5 text-ok" : tone === "warn" ? "size-5 text-warn" : "size-5 text-bad"} aria-hidden />}
      title={title}
      actions={
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          {ar.common.close}
        </Button>
      }
    >
      {result.wa_message_id ? (
        <span>
          {m.waMessageId}: <bdi dir="ltr">{result.wa_message_id}</bdi>
        </span>
      ) : null}
      {!ok && result.final === false ? <span> · {m.willRetry}</span> : null}
    </Notice>
  );
}
