// Unified timeline of a company/contact/deal: kind filter chips, newest first with "تحميل المزيد", and the
// "تسجيل نشاط" form (call / e-mail / meeting / note, outcome, duration, next follow-up → a follow-up task,
// optional attachment uploaded to the same record).

import {
  ArrowLeftRight,
  CalendarClock,
  CircleCheck,
  FileUp,
  Handshake,
  Import,
  Mail,
  MessageCircle,
  NotebookPen,
  Paperclip,
  PencilLine,
  Phone,
  Send,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { uploadAttachment, useActivities, useLogActivity, type ActivityFilter } from "@/features/shared-crm/api";
import { Field, RelativeTime } from "@/features/shared-crm/components/bits";
import { fromRiyadhInput } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import type { Activity, ActivityCreate, EntityType } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  wa_message: MessageCircle,
  call: Phone,
  email: Mail,
  meeting: Handshake,
  note: NotebookPen,
  task_done: CircleCheck,
  stage_change: ArrowLeftRight,
  field_change: PencilLine,
  campaign_send: Send,
  ai_suggestion_applied: Sparkles,
  import: Import,
  attachment_added: Paperclip,
  quote: FileUp,
};

const FILTER_KINDS = [
  "call",
  "email",
  "meeting",
  "note",
  "wa_message",
  "task_done",
  "stage_change",
  "field_change",
  "campaign_send",
];

function payloadLine(a: Activity): string[] {
  const p = (a.payload_json ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof p.outcome === "string" && p.outcome) out.push(`${crm.activities.outcome}: ${p.outcome}`);
  if (typeof p.duration_min === "number") out.push(`${crm.activities.duration}: ${p.duration_min}`);
  if (typeof p.next_action === "string" && p.next_action) out.push(`${crm.activities.nextAction}: ${p.next_action}`);
  return out;
}

export function ActivityItem({ activity, showCompany }: { activity: Activity; showCompany?: boolean }) {
  const Icon = ICONS[activity.kind] ?? CalendarClock;
  const extra = payloadLine(activity);
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0" data-testid="activity-item" data-kind={activity.kind}>
      <span className="relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground">
          <span className="font-semibold text-foreground">{crm.activityKind[activity.kind] ?? activity.kind}</span>
          <RelativeTime value={activity.occurred_at} />
          {activity.actor_name ? <span>{crm.activities.by(activity.actor_name)}</span> : null}
          {showCompany && activity.company_name ? <span>· {activity.company_name}</span> : null}
          {activity.contact_name ? <span>· {activity.contact_name}</span> : null}
        </div>
        {activity.summary ? (
          <p className="mt-0.5 text-sm whitespace-pre-line" dir="auto">
            {activity.summary}
          </p>
        ) : null}
        {extra.length ? <p className="mt-0.5 text-meta text-muted-foreground">{extra.join(" · ")}</p> : null}
      </div>
    </li>
  );
}

type LogKind = ActivityCreate["kind"];
const LOG_KINDS: LogKind[] = ["call", "email", "meeting", "note"];

interface LogFormProps {
  refs: { company_id?: string | null; contact_id?: string | null; deal_id?: string | null };
  /** Where an attached file is stored. */
  attachTo?: { entityType: EntityType; entityId: string };
  onDone?: () => void;
}

export function LogActivityForm({ refs, attachTo, onDone }: LogFormProps) {
  const log = useLogActivity();
  const [kind, setKind] = useState<LogKind>("call");
  const [summary, setSummary] = useState("");
  const [outcome, setOutcome] = useState("");
  const [duration, setDuration] = useState("");
  const [nextAt, setNextAt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setSummary("");
    setOutcome("");
    setDuration("");
    setNextAt("");
    setFile(null);
    setError(null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!summary.trim()) {
      setError(crm.common.required);
      return;
    }
    const next = fromRiyadhInput(nextAt);
    const payload: NonNullable<ActivityCreate["payload_json"]> = {};
    if (outcome.trim()) payload.outcome = outcome.trim();
    if (duration && Number(duration) > 0) payload.duration_min = Math.round(Number(duration));
    if (next) payload.next_followup_at = next;
    log.mutate(
      {
        kind,
        summary: summary.trim(),
        company_id: refs.company_id ?? null,
        contact_id: refs.contact_id ?? null,
        deal_id: refs.deal_id ?? null,
        payload_json: Object.keys(payload).length ? payload : null,
      },
      {
        onSuccess: (res) => {
          const finish = () => {
            toast.success(res?.followup_task_id ? crm.activities.loggedWithTask : crm.activities.logged);
            reset();
            onDone?.();
          };
          if (file && attachTo) {
            uploadAttachment(attachTo.entityType, attachTo.entityId, file)
              .catch((err: unknown) => toast.error(errorMessage(err)))
              .finally(finish);
          } else finish();
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      aria-label={crm.activities.log}
      data-testid="log-activity-form"
    >
      <div role="radiogroup" aria-label={crm.activities.kind} className="flex flex-wrap gap-1.5">
        {LOG_KINDS.map((k) => {
          const Icon = ICONS[k] ?? Phone;
          return (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors hover:bg-surface-2",
                kind === k && "border-brand bg-brand-soft font-medium text-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {crm.activityKind[k]}
            </button>
          );
        })}
      </div>
      <Field label={crm.activities.summary} required error={error}>
        {(id) => (
          <Textarea
            id={id}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            rows={3}
            className="bidi-auto"
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={crm.activities.outcome}>
          {(id) => <Input id={id} value={outcome} onChange={(e) => setOutcome(e.target.value)} className="bidi-auto" />}
        </Field>
        <Field label={crm.activities.duration}>
          {(id) => (
            <Input id={id} type="number" min={0} value={duration} onChange={(e) => setDuration(e.target.value)} />
          )}
        </Field>
        <Field label={crm.activities.nextFollowup} hint={crm.activities.nextFollowupHint}>
          {(id) => (
            <Input id={id} type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)} dir="ltr" />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {attachTo ? (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <Paperclip className="size-4" aria-hidden />
            {file ? <span dir="auto">{file.name}</span> : crm.activities.attach}
            <input
              type="file"
              className="sr-only"
              aria-label={crm.activities.attach}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={crm.common.remove}
                onClick={() => setFile(null)}
              >
                <X aria-hidden />
              </Button>
            ) : null}
          </label>
        ) : (
          <span />
        )}
        <Button type="submit" disabled={log.isPending}>
          {log.isPending ? crm.common.saving : crm.activities.log}
        </Button>
      </div>
    </form>
  );
}

interface TimelineProps {
  filter: Omit<ActivityFilter, "kind">;
  logRefs?: LogFormProps["refs"];
  attachTo?: LogFormProps["attachTo"];
  showCompany?: boolean;
}

export function Timeline({ filter, logRefs, attachTo, showCompany }: TimelineProps) {
  const [kinds, setKinds] = useState<string[]>([]);
  const activities = useActivities({ ...filter, kind: kinds.length ? kinds : undefined });
  const items = activities.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-4">
      {logRefs ? <LogActivityForm refs={logRefs} attachTo={attachTo} /> : null}
      <div role="group" aria-label={crm.activities.filterLabel} className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={kinds.length === 0}
          onClick={() => setKinds([])}
          className={cn(
            "h-7 rounded-sm border px-2.5 text-meta hover:bg-surface-2",
            kinds.length === 0 && "border-brand bg-brand-soft font-medium",
          )}
        >
          {crm.activities.filterAll}
        </button>
        {FILTER_KINDS.map((k) => {
          const on = kinds.includes(k);
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => setKinds(on ? kinds.filter((x) => x !== k) : [...kinds, k])}
              className={cn(
                "h-7 rounded-sm border px-2.5 text-meta hover:bg-surface-2",
                on && "border-brand bg-brand-soft font-medium",
              )}
            >
              {crm.activityKind[k]}
            </button>
          );
        })}
      </div>
      {activities.isPending ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : activities.isError ? (
        <ErrorState error={activities.error} onRetry={() => void activities.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState compact icon={CalendarClock} title={crm.activities.empty} />
      ) : (
        <>
          <ol
            className="relative flex flex-col before:absolute before:inset-y-2 before:start-4 before:w-px before:bg-border"
            aria-label={crm.activities.title}
          >
            {items.map((a) => (
              <ActivityItem key={a.id} activity={a} showCompany={showCompany} />
            ))}
          </ol>
          {activities.hasNextPage ? (
            <Button
              variant="outline"
              className="self-center"
              onClick={() => void activities.fetchNextPage()}
              disabled={activities.isFetchingNextPage}
            >
              {activities.isFetchingNextPage ? crm.common.loading : crm.common.loadMore}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
