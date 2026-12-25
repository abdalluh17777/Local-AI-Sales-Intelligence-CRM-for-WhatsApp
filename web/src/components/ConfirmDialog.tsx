import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ar } from "@/lib/i18n/ar";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" for destructive actions (red confirm button). */
  variant?: "primary" | "danger";
  /** May return a promise: the dialog shows a busy state and closes when it resolves (stays open if it rejects). */
  onConfirm: () => unknown;
  children?: ReactNode;
}

/** Confirmation dialog (never window.confirm): title, body, Cancel (secondary) and Confirm (primary/danger). */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = ar.common.confirm,
  cancelLabel = ar.common.cancel,
  variant = "primary",
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  async function handleConfirm() {
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      /* the caller reports the error (toast); keep the dialog open */
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={variant === "danger" ? "destructive" : "default"} onClick={handleConfirm} disabled={busy}>
            {busy ? ar.common.saving : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
