import { Play, Sparkles, Square } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentUser } from "@/features/auth/api";
import { useCurrentShift, useEndShift, useShifts, useStartShift } from "@/features/shifts/api";
import type { Shift } from "@/lib/api/contract";
import { formatDateTime, formatElapsed, formatTime } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

function summaryText(summary: unknown): string | null {
  if (!summary) return null;
  if (typeof summary === "string") return summary;
  if (typeof summary === "object") {
    const s = summary as Record<string, unknown>;
    for (const key of ["summary", "text", "digest"]) if (typeof s[key] === "string") return s[key];
  }
  return null;
}

function PreviousNote({ shift }: { shift: Shift }) {
  return (
    <div className="rounded-lg border bg-surface-2 p-3">
      <p className="text-meta font-semibold text-muted-foreground">{ar.shift.previousNote}</p>
      <p className="mt-1 text-sm whitespace-pre-line" dir="auto">
        {shift.handover_note}
      </p>
      <p className="mt-1 text-meta text-faint">
        {shift.user_name} · <time dateTime={shift.ended_at ?? undefined}>{formatDateTime(shift.ended_at)}</time>
      </p>
    </div>
  );
}

/** Start/end shift, current operator and elapsed time, handover note and the AI digest slot. */
export function ShiftPanel({ onDone }: { onDone?: () => void }) {
  const me = useCurrentUser();
  const current = useCurrentShift();
  const recent = useShifts(5);
  const start = useStartShift();
  const end = useEndShift();
  const [note, setNote] = useState("");
  const now = useNow(30_000);
  const noteId = useId();

  if (current.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-9 w-32" />
      </div>
    );
  }
  if (current.isError) return <ErrorState error={current.error} onRetry={() => void current.refetch()} />;

  const shift = current.data;
  const previous = recent.data?.find((s) => s.ended_at && s.handover_note && s.id !== shift?.id);

  if (!shift) {
    return (
      <div className="flex flex-col gap-4">
        <div>
          <p className="font-medium">{ar.shift.none}</p>
          <p className="text-sm text-muted-foreground">{ar.shift.noneHint}</p>
        </div>
        {previous ? <PreviousNote shift={previous} /> : null}
        <div>
          <Button
            onClick={() =>
              start.mutate(undefined, {
                onSuccess: () => {
                  toast.success(ar.shift.started);
                  onDone?.();
                },
              })
            }
            disabled={start.isPending}
          >
            <Play aria-hidden />
            {start.isPending ? ar.shift.starting : ar.shift.start}
          </Button>
        </div>
      </div>
    );
  }

  const isMine = me ? shift.user_id === me.id : true;
  const digest = summaryText(shift.ai_summary_json);

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-3 gap-3 rounded-lg border p-3">
        <div className="min-w-0">
          <dt className="text-meta text-muted-foreground">{ar.shift.operator}</dt>
          <dd className="truncate font-medium" data-testid="shift-user">
            {shift.user_name}
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">{ar.shift.startedAt}</dt>
          <dd className="tabular">
            <time dateTime={shift.started_at}>{formatTime(shift.started_at)}</time>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">{ar.shift.elapsed}</dt>
          <dd className="font-semibold tabular" dir="ltr" data-testid="shift-elapsed">
            {formatElapsed(shift.started_at, now)}
          </dd>
        </div>
      </dl>
      {!isMine ? <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">{ar.shift.otherUser}</p> : null}
      {previous ? <PreviousNote shift={previous} /> : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={noteId}>{ar.shift.handoverNote}</Label>
        <Textarea
          id={noteId}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={ar.shift.handoverPlaceholder}
          rows={4}
          className="bidi-auto max-h-60"
        />
      </div>

      <div className="flex items-start gap-2 rounded-lg bg-brand-soft p-3">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0">
          <p className="text-meta font-semibold">{ar.shift.aiDigest}</p>
          <p className="text-sm text-muted-foreground" dir="auto">
            {digest ?? ar.shift.aiDigestPending}
          </p>
        </div>
      </div>

      <div>
        <Button
          variant="outline"
          onClick={() =>
            end.mutate(
              { id: shift.id, handover_note: note.trim() },
              {
                onSuccess: () => {
                  setNote("");
                  toast.success(ar.shift.ended);
                  onDone?.();
                },
              },
            )
          }
          disabled={end.isPending}
        >
          <Square aria-hidden />
          {end.isPending ? ar.shift.ending : ar.shift.end}
        </Button>
      </div>
    </div>
  );
}
