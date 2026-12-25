// /deals/:id — header (title editable inline, company link, status and stage chips; «مكسوبة», «مفقودة», delete),
// fields form, quotes (editor, preview, PDF), timeline and files of the deal.

import { ArrowRight, Building2, CircleX, Pencil, Trash2, Trophy } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDeal, useDeleteDeal, useLoseDeal, usePipelines, useUpdateDeal, useWinDeal } from "@/features/deals/api";
import { DealStatusChip, OwnerAvatar, StageChip } from "@/features/deals/components/DealBits";
import { DealFields } from "@/features/deals/components/DealFields";
import { QuotesPanel } from "@/features/deals/components/QuotesPanel";
import { LostReasonDialog, MoveDialogs } from "@/features/deals/components/StageDialogs";
import { stagesOf } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { useMoveFlow } from "@/features/deals/moveFlow";
import { AttachmentsPanel } from "@/features/shared-crm/components/Attachments";
import { InfoRow, MoneySar, Panel, RelativeTime } from "@/features/shared-crm/components/bits";
import { Timeline } from "@/features/shared-crm/components/Timeline";
import { crm } from "@/features/shared-crm/i18n";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import type { Deal } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatDate, formatDateTime } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

function BackLink() {
  return (
    <Link to="/deals" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowRight className="size-4 ltr:rotate-180" aria-hidden />
      {dl.backToDeals}
    </Link>
  );
}

function TitleEditor({ deal, onDone }: { deal: Deal; onDone: () => void }) {
  const update = useUpdateDeal();
  const [draft, setDraft] = useState(deal.title);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const title = draft.trim();
    if (!title) {
      setError(dl.page.titleRequired);
      return;
    }
    if (title === deal.title) {
      onDone();
      return;
    }
    update
      .mutateAsync({ id: deal.id, title })
      .then(() => {
        toast.success(dl.page.saved);
        onDone();
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-1">
      <h1 className="sr-only">{deal.title}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onDone();
            }
          }}
          aria-label={dl.page.titleLabel}
          aria-invalid={Boolean(error)}
          maxLength={300}
          className="bidi-auto h-10 max-w-xl flex-1 text-title font-semibold"
          dir="auto"
          autoFocus
        />
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? crm.common.saving : dl.page.saveTitle}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone} disabled={update.isPending}>
          {crm.common.cancel}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function DealHeader({ deal, actions }: { deal: Deal; actions: ReactNode }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="mb-6 flex flex-col gap-3">
      <title>{`${deal.title} · ${ar.app.name}`}</title>
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {editing ? (
            <TitleEditor deal={deal} onDone={() => setEditing(false)} />
          ) : (
            <div className="flex min-w-0 items-start gap-1">
              <h1 className="min-w-0 text-page font-semibold break-words text-foreground" dir="auto">
                {deal.title}
              </h1>
              <Button variant="ghost" size="icon-sm" className="mt-0.5" onClick={() => setEditing(true)} aria-label={dl.page.editTitle} title={dl.page.editTitle}>
                <Pencil aria-hidden />
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              to={`/companies/${encodeURIComponent(deal.company_id)}`}
              className="inline-flex min-w-0 items-center gap-1 font-medium text-brand hover:underline"
              dir="auto"
            >
              <Building2 className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{deal.company_name ?? crm.common.company}</span>
            </Link>
            <DealStatusChip status={deal.status} />
            <StageChip name={deal.stage_name} />
            <MoneySar value={deal.value_sar} className="font-semibold" />
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      </div>
    </div>
  );
}

function SummaryPanel({ deal }: { deal: Deal }) {
  return (
    <Panel title={dl.page.summary} testId="deal-summary">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <InfoRow label={dl.columns.value}>
          <MoneySar value={deal.value_sar} className="font-semibold" />
        </InfoRow>
        <InfoRow label={dl.page.weighted}>
          <MoneySar value={deal.weighted_value_sar} />
        </InfoRow>
        <InfoRow label={dl.columns.probability}>
          <span className="tabular">{deal.probability === null ? crm.common.none : `${deal.probability}%`}</span>
        </InfoRow>
        <InfoRow label={dl.columns.expectedClose}>
          <span className="tabular">{formatDate(deal.expected_close_on)}</span>
        </InfoRow>
        <InfoRow label={dl.columns.status}>
          <DealStatusChip status={deal.status} />
        </InfoRow>
        <InfoRow label={dl.columns.owner}>
          {deal.owner_name ? (
            <span className="flex items-center gap-1.5">
              <OwnerAvatar name={deal.owner_name} decorative />
              {deal.owner_name}
            </span>
          ) : (
            <span className="text-muted-foreground">{crm.common.unassigned}</span>
          )}
        </InfoRow>
        {deal.won_at ? (
          <InfoRow label={dl.page.wonAt}>
            <span className="tabular">{formatDateTime(deal.won_at)}</span>
          </InfoRow>
        ) : null}
        {deal.lost_at ? (
          <InfoRow label={dl.page.lostAt}>
            <span className="tabular">{formatDateTime(deal.lost_at)}</span>
          </InfoRow>
        ) : null}
        {deal.lost_reason ? (
          <InfoRow label={dl.page.lostReason} className="col-span-2">
            <span dir="auto">{deal.lost_reason}</span>
          </InfoRow>
        ) : null}
        <InfoRow label={crm.common.createdAt}>
          <RelativeTime value={deal.created_at} />
        </InfoRow>
        <InfoRow label={crm.common.updatedAt}>
          <RelativeTime value={deal.updated_at} />
        </InfoRow>
      </dl>
    </Panel>
  );
}

function DealView({ deal, onDeleting }: { deal: Deal; onDeleting: (deleting: boolean) => void }) {
  const navigate = useNavigate();
  const pipelines = usePipelines();
  const stages = stagesOf(pipelines.data?.find((p) => p.id === deal.pipeline_id));
  const flow = useMoveFlow(null);
  const win = useWinDeal();
  const lose = useLoseDeal();
  const del = useDeleteDeal();
  const [dialog, setDialog] = useState<"won" | "lost" | "delete" | null>(null);
  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };

  const actions = (
    <>
      {deal.status !== "won" ? (
        <Button variant="outline" onClick={() => setDialog("won")}>
          <Trophy className="text-ok" aria-hidden />
          {dl.status.markWon}
        </Button>
      ) : null}
      {deal.status !== "lost" ? (
        <Button variant="outline" onClick={() => setDialog("lost")}>
          <CircleX className="text-bad" aria-hidden />
          {dl.status.markLost}
        </Button>
      ) : null}
      <Button variant="ghost" size="icon" onClick={() => setDialog("delete")} aria-label={dl.page.delete} title={dl.page.delete}>
        <Trash2 aria-hidden />
      </Button>
    </>
  );

  return (
    <>
      <DealHeader deal={deal} actions={actions} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <DealFields deal={deal} stages={stages} flow={flow} />
          <QuotesPanel deal={deal} />
          <Panel>
            <Tabs defaultValue="timeline" className="gap-4">
              <TabsList>
                <TabsTrigger value="timeline">{dl.page.timeline}</TabsTrigger>
                <TabsTrigger value="files">{dl.page.files}</TabsTrigger>
              </TabsList>
              <TabsContent value="timeline">
                <Timeline
                  filter={{ deal_id: deal.id }}
                  logRefs={{ company_id: deal.company_id, deal_id: deal.id }}
                  attachTo={{ entityType: "deal", entityId: deal.id }}
                />
              </TabsContent>
              <TabsContent value="files">
                <AttachmentsPanel entityType="deal" entityId={deal.id} />
              </TabsContent>
            </Tabs>
          </Panel>
        </div>
        <aside className="flex min-w-0 flex-col gap-4" aria-label={dl.page.summary}>
          <SummaryPanel deal={deal} />
        </aside>
      </div>

      <ConfirmDialog
        open={dialog === "won"}
        onOpenChange={closeDialog}
        title={dl.status.wonTitle}
        description={dl.status.wonDescription(deal.title)}
        confirmLabel={dl.status.wonConfirm}
        onConfirm={() => win.mutateAsync(deal.id).then(() => toast.success(dl.status.wonDone))}
      />
      <LostReasonDialog
        open={dialog === "lost"}
        onOpenChange={closeDialog}
        dealTitle={deal.title}
        onConfirm={(reason) => lose.mutateAsync({ id: deal.id, lost_reason: reason }).then(() => toast.success(dl.status.lostDone))}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={closeDialog}
        title={dl.page.deleteTitle}
        description={dl.page.deleteDescription(deal.title)}
        confirmLabel={crm.common.delete}
        variant="danger"
        onConfirm={() => {
          // Stop the detail query first so the invalidation after the delete does not refetch a 404.
          onDeleting(true);
          return del
            .mutateAsync(deal.id)
            .then(() => {
              toast.success(dl.page.deleted);
              void navigate("/deals", { replace: true });
            })
            .catch((err: unknown) => {
              onDeleting(false);
              throw err;
            });
        }}
      />
      <MoveDialogs flow={flow} />
    </>
  );
}

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-5 w-1/3" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Skeleton className="h-72" />
        <Skeleton className="h-56" />
      </div>
    </div>
  );
}

export default function DealPage() {
  useCrmLiveRefresh();
  const { id = "" } = useParams();
  const [deleting, setDeleting] = useState(false);
  const deal = useDeal(id, !deleting);
  const showSkeleton = useDelayedFlag(deal.isPending);

  if (deal.isPending) {
    return (
      <>
        <title>{`${dl.deal} · ${ar.app.name}`}</title>
        {showSkeleton ? <PageSkeleton /> : null}
      </>
    );
  }
  if (deal.isError) {
    return (
      <>
        <PageHeader title={dl.deal}>
          <BackLink />
        </PageHeader>
        <ErrorState title={dl.page.notFound} error={deal.error} onRetry={() => void deal.refetch()} />
      </>
    );
  }
  return <DealView key={deal.data.id} deal={deal.data} onDeleting={setDeleting} />;
}
