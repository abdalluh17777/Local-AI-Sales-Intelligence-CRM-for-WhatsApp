import { Minus, PencilLine, Plus } from "lucide-react";
import { useId, useState } from "react";

import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Switch } from "@/components/ui/switch";
import { ta } from "@/features/settings/audit/i18n";
import { diffRows, pretty, type DiffKind } from "@/features/settings/audit/diff";
import { Drawer } from "@/features/shared-crm/components/Drawer";
import { crm } from "@/features/shared-crm/i18n";
import type { AuditEntry } from "@/features/shared-crm/types";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

function KindChip({ kind }: { kind: DiffKind }) {
  if (kind === "changed") return <StatusChip tone="warn" icon={PencilLine} label={ta.diff.changed} />;
  if (kind === "added") return <StatusChip tone="ok" icon={Plus} label={ta.diff.added} />;
  if (kind === "removed") return <StatusChip tone="bad" icon={Minus} label={ta.diff.removed} />;
  return <span className="sr-only">{ta.diff.same}</span>;
}

function DiffTable({ entry }: { entry: AuditEntry }) {
  const [showSame, setShowSame] = useState(true);
  const switchId = useId();
  const rows = diffRows(entry.before_json, entry.after_json);
  const changed = rows.filter((r) => r.kind !== "same").length;
  const visible = showSame ? rows : rows.filter((r) => r.kind !== "same");
  if (!rows.length) return <p className="text-sm text-muted-foreground">{ta.diff.noData}</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium" data-testid="diff-count">
          {ta.diff.changedCount(changed)}
        </p>
        <span className="flex items-center gap-2">
          <Switch id={switchId} checked={showSame} onCheckedChange={setShowSame} />
          <label htmlFor={switchId} className="text-sm">
            {ta.diff.showUnchanged}
          </label>
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full table-fixed text-sm" aria-label={ta.diff.title}>
          <colgroup>
            <col className="w-40" />
            <col />
            <col />
          </colgroup>
          <thead className="bg-surface-2">
            <tr>
              <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ta.diff.field}
              </th>
              <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ta.diff.before}
              </th>
              <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ta.diff.after}
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.key} className="border-t align-top" data-testid="diff-row" data-kind={r.kind}>
                <th scope="row" className="px-3 py-2 text-start font-normal">
                  <span className="flex flex-col items-start gap-1">
                    <Ltr className="font-mono text-meta break-all">{r.key}</Ltr>
                    <KindChip kind={r.kind} />
                  </span>
                </th>
                <td
                  className={cn("px-3 py-2", (r.kind === "changed" || r.kind === "removed") && "bg-bad-soft")}
                  data-testid="diff-before"
                >
                  <pre dir="ltr" className="font-mono text-meta break-words whitespace-pre-wrap">
                    {r.kind === "added" ? ta.diff.missing : pretty(r.before)}
                  </pre>
                </td>
                <td
                  className={cn("px-3 py-2", (r.kind === "changed" || r.kind === "added") && "bg-ok-soft")}
                  data-testid="diff-after"
                >
                  <pre dir="ltr" className="font-mono text-meta break-words whitespace-pre-wrap">
                    {r.kind === "removed" ? ta.diff.missing : pretty(r.after)}
                  </pre>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Drawer with the entry's metadata and a field-by-field before | after comparison. */
export function AuditDiff({
  entry,
  actorName,
  onClose,
}: {
  entry: AuditEntry | null;
  actorName: string;
  onClose: () => void;
}) {
  return (
    <Drawer
      open={entry !== null}
      onOpenChange={(o) => !o && onClose()}
      title={ta.diff.title}
      size="wide"
      testId="audit-diff"
    >
      {entry ? (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg bg-surface-2 p-3 text-sm">
            <dt className="text-muted-foreground">{ta.diff.action}</dt>
            <dd>
              <Ltr className="font-mono">{entry.action}</Ltr>
            </dd>
            <dt className="text-muted-foreground">{ta.diff.entity}</dt>
            <dd className="flex flex-wrap items-center gap-2">
              <span>{entry.entity_type ? (crm.entityType[entry.entity_type] ?? entry.entity_type) : crm.common.none}</span>
              {entry.entity_id ? <Ltr className="font-mono text-meta text-muted-foreground">{entry.entity_id}</Ltr> : null}
            </dd>
            <dt className="text-muted-foreground">{ta.diff.actor}</dt>
            <dd>{actorName}</dd>
            <dt className="text-muted-foreground">{ta.diff.at}</dt>
            <dd className="tabular">
              <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>
            </dd>
            {entry.ip ? (
              <>
                <dt className="text-muted-foreground">{ta.diff.ip}</dt>
                <dd>
                  <Ltr className="font-mono text-meta">{entry.ip}</Ltr>
                </dd>
              </>
            ) : null}
          </dl>
          <DiffTable key={entry.id} entry={entry} />
        </div>
      ) : null}
    </Drawer>
  );
}
