import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useReloadMemory } from "@/features/memory/api";
import { tm } from "@/features/memory/i18n";
import type { ReloadOut } from "@/features/shared-wa/types";
import { ar } from "@/lib/i18n/ar";
import { formatNumber } from "@/lib/format";

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))) : []);

function errorLines(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((e) => {
    if (e && typeof e === "object") {
      return Object.entries(e as Record<string, unknown>)
        .map(([k, val]) => `${k}: ${typeof val === "string" ? val : JSON.stringify(val)}`)
        .join(" — ");
    }
    return String(e);
  });
}

function PathList({ label, items, testId }: { label: string; items: string[]; testId: string }) {
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <p className="flex items-center justify-between gap-2 text-sm font-medium">
        {label}
        <span className="rounded-sm bg-surface-2 px-1.5 text-meta tabular">{formatNumber(items.length)}</span>
      </p>
      {items.length ? (
        <ul className="max-h-32 overflow-y-auto rounded-md bg-surface-2 px-3 py-1.5 text-meta">
          {items.map((p, i) => (
            <li key={i} className="truncate" title={p}>
              <bdi dir="ltr">{p}</bdi>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-faint">{tm.reloadNone}</p>
      )}
    </div>
  );
}

function ReloadReport({ report }: { report: ReloadOut }) {
  const errors = errorLines(report.errors);
  return (
    <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto" data-testid="reload-report">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="col-span-2 flex flex-col">
          <dt className="text-meta text-muted-foreground">{tm.reloadRoot}</dt>
          <dd className="truncate">
            <bdi dir="ltr">{report.root ?? ""}</bdi>
          </dd>
        </div>
        <div className="flex flex-col rounded-md border p-2">
          <dt className="text-meta text-muted-foreground">{tm.reloadFiles}</dt>
          <dd className="text-title font-semibold tabular" data-testid="reload-files">
            {formatNumber(report.files)}
          </dd>
        </div>
        <div className="flex flex-col rounded-md border p-2">
          <dt className="text-meta text-muted-foreground">{tm.reloadUnchanged}</dt>
          <dd className="text-title font-semibold tabular">{formatNumber(report.unchanged)}</dd>
        </div>
      </dl>
      <PathList label={tm.reloadCreated} items={list(report.created)} testId="reload-created" />
      <PathList label={tm.reloadUpdated} items={list(report.updated)} testId="reload-updated" />
      <PathList label={tm.reloadReactivated} items={list(report.reactivated)} testId="reload-reactivated" />
      <PathList label={tm.reloadDeactivated} items={list(report.deactivated)} testId="reload-deactivated" />
      <PathList label={tm.reloadSkipped} items={list(report.skipped)} testId="reload-skipped" />
      <PathList label={tm.reloadErrors} items={errors} testId="reload-errors" />
    </div>
  );
}

/** Admin: confirm, POST /api/memory/reload, then the import report in a dialog. */
export function ReloadButton() {
  const reload = useReloadMemory();
  const [confirm, setConfirm] = useState(false);
  const [report, setReport] = useState<ReloadOut | null>(null);
  return (
    <>
      <Button variant="outline" onClick={() => setConfirm(true)} disabled={reload.isPending} data-testid="memory-reload">
        <RefreshCw aria-hidden />
        {tm.reload}
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={tm.reloadConfirmTitle}
        description={tm.reloadConfirmBody}
        confirmLabel={tm.reloadConfirm}
        onConfirm={async () => {
          setReport(await reload.mutateAsync());
        }}
      />
      <Dialog open={report !== null} onOpenChange={(o) => !o && setReport(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tm.reloadTitle}</DialogTitle>
            <DialogDescription className="sr-only">{tm.reloadTitle}</DialogDescription>
          </DialogHeader>
          {report ? <ReloadReport report={report} /> : null}
          <DialogFooter>
            <Button onClick={() => setReport(null)}>{ar.common.close}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
