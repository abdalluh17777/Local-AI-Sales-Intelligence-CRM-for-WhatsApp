import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useRestoreBackup } from "@/features/settings/backup/api";
import { tb } from "@/features/settings/backup/i18n";
import { Field } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Backup, RestoreResult } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatDateTime } from "@/lib/format";

const CONFIRM_WORD = "RESTORE";

function RestoreDone({ result, onClose }: { result: RestoreResult; onClose: () => void }) {
  const ok = result.integrity.toLowerCase() === "ok";
  return (
    <div className="flex flex-col gap-4" data-testid="restore-result">
      <DialogHeader>
        <DialogTitle>{tb.dialog.doneTitle}</DialogTitle>
        <DialogDescription className="leading-7" dir="auto">
          {result.instructions_ar}
        </DialogDescription>
      </DialogHeader>
      <section aria-labelledby="restore-steps" className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3">
        <h3 id="restore-steps" className="flex items-center gap-2 text-sm font-semibold">
          <TriangleAlert className="size-4 text-warn" aria-hidden />
          {tb.dialog.nextSteps}
        </h3>
        <ol className="flex list-decimal flex-col gap-1.5 ps-6 text-sm leading-6">
          {result.steps.map((s, i) => (
            <li key={i} dir="auto" className="break-words">
              {s}
            </li>
          ))}
        </ol>
      </section>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{tb.dialog.safetyBackup}</dt>
        <dd className="min-w-0 break-all">
          <Ltr className="font-mono text-meta">{result.safety_backup}</Ltr>
        </dd>
        <dt className="text-muted-foreground">{tb.dialog.restoredDb}</dt>
        <dd className="min-w-0 break-all">
          <Ltr className="font-mono text-meta">{result.restored_db}</Ltr>
        </dd>
        <dt className="text-muted-foreground">{tb.dialog.integrity}</dt>
        <dd>
          {ok ? (
            <StatusChip tone="ok" icon={CircleCheck} label={`${tb.dialog.integrityOk} (${result.integrity})`} />
          ) : (
            <StatusChip tone="warn" icon={CircleAlert} label={tb.dialog.integrityBad(result.integrity)} />
          )}
        </dd>
      </dl>
      <DialogFooter>
        <Button onClick={onClose}>{tb.dialog.close}</Button>
      </DialogFooter>
    </div>
  );
}

function RestoreForm({ backup, onClose }: { backup: Backup; onClose: () => void }) {
  const restore = useRestoreBackup();
  const [typed, setTyped] = useState("");
  const armed = typed === CONFIRM_WORD;

  if (restore.data) return <RestoreDone result={restore.data} onClose={onClose} />;

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (armed && !restore.isPending) restore.mutate(backup.name);
      }}
    >
      <DialogHeader>
        <DialogTitle>{tb.dialog.title}</DialogTitle>
        <DialogDescription className="flex flex-col gap-0.5">
          <span>
            {tb.dialog.file}: <Ltr className="font-mono text-meta">{backup.name}</Ltr>
          </span>
          <span>
            {tb.dialog.takenAt}: <span className="tabular">{formatDateTime(backup.created_at)}</span>
          </span>
        </DialogDescription>
      </DialogHeader>
      <section aria-labelledby="restore-what" className="flex flex-col gap-2">
        <h3 id="restore-what" className="text-sm font-semibold">
          {tb.dialog.whatHappens}
        </h3>
        <ol className="flex list-decimal flex-col gap-1 ps-6 text-sm leading-6 text-muted-foreground">
          {tb.dialog.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p className="flex items-start gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
          {tb.dialog.warning}
        </p>
      </section>
      <Field label={tb.dialog.typeLabel} hint={tb.dialog.typeHint}>
        {(id) => (
          <Input
            id={id}
            dir="ltr"
            value={typed}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            className="font-mono"
          />
        )}
      </Field>
      {restore.error ? (
        <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {errorMessage(restore.error)}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={restore.isPending}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" variant="destructive" disabled={!armed || restore.isPending}>
          {restore.isPending ? tb.dialog.preparing : tb.dialog.confirm}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Restore gate: explains the procedure, needs "RESTORE" typed exactly, then shows the API's stop/swap/start steps. */
export function RestoreDialog({ backup, onClose }: { backup: Backup | null; onClose: () => void }) {
  return (
    <Dialog open={backup !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="restore-dialog">
        {backup ? <RestoreForm key={backup.name} backup={backup} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}
