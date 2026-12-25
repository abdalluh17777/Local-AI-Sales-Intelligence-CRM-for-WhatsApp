// «مفقودة» dialog (required reason) and the dialogs of a stage move into a won/lost stage.

import { useState, type FormEvent } from "react";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { dl } from "@/features/deals/i18n";
import type { MoveFlow } from "@/features/deals/moveFlow";
import { Field } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";

interface LostFormProps {
  dealTitle: string;
  onConfirm: (reason: string) => Promise<unknown>;
  onDone: () => void;
  onCancel: () => void;
}

function LostForm({ dealTitle, onConfirm, onDone, onCancel }: LostFormProps) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = reason.trim();
    if (!text) {
      setError(dl.status.lostReasonRequired);
      return;
    }
    setBusy(true);
    onConfirm(text)
      .then(onDone)
      .catch(() => setBusy(false)); // the mutation reports the API's message; the dialog stays open
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{dl.status.lostTitle}</DialogTitle>
        <DialogDescription>{dl.status.lostDescription(dealTitle)}</DialogDescription>
      </DialogHeader>
      <Field label={dl.status.lostReason} required error={error}>
        {(id) => (
          <Textarea
            id={id}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (error) setError(null);
            }}
            placeholder={dl.status.lostReasonPlaceholder}
            aria-required
            aria-invalid={Boolean(error)}
            maxLength={2000}
            rows={3}
            className="bidi-auto"
            dir="auto"
          />
        )}
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" variant="destructive" disabled={busy}>
          {busy ? crm.common.saving : dl.status.lostConfirm}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Asks for the (required) lost reason; stays open when the API refuses. */
export function LostReasonDialog({
  open,
  onOpenChange,
  dealTitle,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dealTitle: string;
  onConfirm: (reason: string) => Promise<unknown>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <LostForm
          dealTitle={dealTitle}
          onConfirm={onConfirm}
          onDone={() => onOpenChange(false)}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Won confirmation and lost reason for a pending stage move (useMoveFlow). */
export function MoveDialogs({ flow }: { flow: MoveFlow }) {
  const p = flow.pending;
  return (
    <>
      <ConfirmDialog
        open={Boolean(p?.stage.is_won)}
        onOpenChange={(o) => {
          if (!o) flow.close();
        }}
        title={dl.status.wonTitle}
        description={p ? dl.status.wonDescription(p.deal.title) : undefined}
        confirmLabel={dl.status.wonConfirm}
        onConfirm={() => flow.confirm()}
      />
      <LostReasonDialog
        open={Boolean(p?.stage.is_lost)}
        onOpenChange={(o) => {
          if (!o) flow.close();
        }}
        dealTitle={p?.deal.title ?? ""}
        onConfirm={(reason) => flow.confirm(reason)}
      />
    </>
  );
}
