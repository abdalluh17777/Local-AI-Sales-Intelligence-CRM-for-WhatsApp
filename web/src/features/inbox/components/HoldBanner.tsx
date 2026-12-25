import { Ban, Loader2, MessageCircleWarning, Undo2 } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useConfirmOptOut, useReleaseHold } from "@/features/inbox/api";
import { ti } from "@/features/inbox/i18n";
import { hasCode } from "@/features/shared-wa/api";
import type { Hold } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface HoldBannerProps {
  conversationId: string;
  hold: Hold;
}

function OptOutDialog({ conversationId, open, onOpenChange }: { conversationId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const confirm = useConfirmOptOut(conversationId);
  const [reason, setReason] = useState("");
  const reasonId = useId();
  const submit = () =>
    confirm.mutate(reason.trim() || null, {
      onSuccess: () => {
        toast.success(ti.optOutDone);
        onOpenChange(false);
      },
      onError: (err) => {
        if (hasCode(err, "opted_out")) {
          toast(errorMessage(err));
          onOpenChange(false);
        } else toast.error(errorMessage(err));
      },
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !confirm.isPending && onOpenChange(o)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md" data-testid="optout-dialog">
        <DialogHeader>
          <DialogTitle>{ti.optOutTitle}</DialogTitle>
          <DialogDescription>{ti.optOutBody}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={reasonId}>{ti.optOutReason}</Label>
          <Textarea
            id={reasonId}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={ti.optOutReasonPlaceholder}
            rows={2}
            dir="auto"
            maxLength={500}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={confirm.isPending}>
            {ar.common.cancel}
          </Button>
          <Button variant="destructive" onClick={submit} disabled={confirm.isPending} data-testid="optout-confirm">
            {confirm.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Ban aria-hidden />}
            {ti.holdConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReleaseDialog({ conversationId, open, onOpenChange }: { conversationId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const release = useReleaseHold(conversationId);
  const [resume, setResume] = useState(false);
  const name = useId();
  const submit = () =>
    release.mutate(resume, {
      onSuccess: (r) => {
        toast.success(resume ? ti.releaseResumed(r?.released ?? 0) : ti.releaseCancelled(r?.cancelled ?? 0));
        onOpenChange(false);
      },
      onError: (err) => {
        if (hasCode(err, "no_hold")) {
          toast(ti.noHold);
          onOpenChange(false);
        } else toast.error(errorMessage(err));
      },
    });
  const option = (value: boolean, title: string, hint: string) => (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors hover:bg-surface-2",
        resume === value && "border-brand bg-brand-soft hover:bg-brand-soft",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={resume === value}
        onChange={() => setResume(value)}
        className="mt-1 size-4 accent-[var(--accent)]"
        data-testid={value ? "release-resume" : "release-cancel"}
      />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-meta text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !release.isPending && onOpenChange(o)}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg" data-testid="release-dialog">
        <DialogHeader>
          <DialogTitle>{ti.releaseTitle}</DialogTitle>
          <DialogDescription>{ti.releaseBody}</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-2" disabled={release.isPending}>
          <legend className="sr-only">{ti.releaseBody}</legend>
          {option(false, ti.releaseCancel, ti.releaseCancelHint)}
          {option(true, ti.releaseResume, ti.releaseResumeHint)}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={release.isPending}>
            {ar.common.cancel}
          </Button>
          <Button onClick={submit} disabled={release.isPending} data-testid="release-confirm">
            {release.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}
            {ti.releaseConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Amber banner at the top of a thread whose last reply looks like an opt-out but is not certain:
 * «طلب إلغاء محتمل — الكلمة: … — الإرسالات المعلقة: n» with the two decisions (confirm / not an opt-out).
 */
export function HoldBanner({ conversationId, hold }: HoldBannerProps) {
  const [dialog, setDialog] = useState<"optout" | "release" | null>(null);
  return (
    <div role="alert" className="flex flex-col gap-2 border-b border-warn/40 bg-warn-soft px-4 py-3" data-testid="hold-banner">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <MessageCircleWarning className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-semibold text-foreground">{ti.holdTitle}</span>
          {hold.keyword ? (
            <>
              {" — "}
              <span data-testid="hold-keyword">{ti.holdKeyword(hold.keyword)}</span>
            </>
          ) : null}
          {" — "}
          <span className="tabular" data-testid="hold-sends">
            {ti.holdSends(hold.held_sends)}
          </span>
        </p>
      </div>
      {hold.text ? (
        <blockquote className="ms-8 rounded-md border-s-4 border-warn/60 bg-card/70 px-3 py-1.5 text-sm" dir="auto">
          {hold.text}
        </blockquote>
      ) : null}
      <p className="ms-8 text-meta text-muted-foreground">{ti.holdExplain}</p>
      <div className="ms-8 flex flex-wrap gap-2">
        <Button size="sm" variant="destructive" onClick={() => setDialog("optout")} data-testid="hold-optout">
          <Ban aria-hidden />
          {ti.holdConfirm}
        </Button>
        <Button size="sm" variant="outline" className="bg-card" onClick={() => setDialog("release")} data-testid="hold-release">
          <Undo2 aria-hidden />
          {ti.holdRelease}
        </Button>
      </div>
      <OptOutDialog conversationId={conversationId} open={dialog === "optout"} onOpenChange={(o) => setDialog(o ? "optout" : null)} />
      <ReleaseDialog conversationId={conversationId} open={dialog === "release"} onOpenChange={(o) => setDialog(o ? "release" : null)} />
    </div>
  );
}
