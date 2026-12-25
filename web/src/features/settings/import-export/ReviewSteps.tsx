import { CircleAlert, CircleCheck, CircleHelp, Info, ShieldCheck, TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Link } from "react-router";

import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ti } from "@/features/settings/import-export/i18n";
import {
  auditSheetNames,
  cellText,
  DECISIONS,
  effectiveDecision,
  MODES,
  type Assignments,
} from "@/features/settings/import-export/wizard";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import type { ImportAnalysis, ImportCommit, ImportDecision, ImportMode, ImportPreview } from "@/features/shared-crm/types";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const MAX_WARNINGS = 200;

/** Step 4: one row per source column with its target field (or "تجاهل"); «اسم الشركة» is required. */
export function StepMapping({
  analysis,
  headersKnown,
  assignments,
  onAssign,
  nameError,
}: {
  analysis: ImportAnalysis;
  headersKnown: boolean;
  assignments: Assignments;
  onAssign: (header: string, target: string | null) => void;
  nameError: boolean;
}) {
  if (!headersKnown) {
    return (
      <p className="flex items-start gap-2 rounded-lg border bg-surface-2 px-3 py-2 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        {ti.mapping.auto}
      </p>
    );
  }
  const first = analysis.sample_rows[0] ?? {};
  const options = analysis.target_fields.map((f) => ({
    value: f.key,
    label: f.key === "name" ? `${f.label_ar} (${ti.mapping.required})` : f.label_ar,
  }));
  const mapped = Object.values(assignments).filter(Boolean).length;
  const hasName = Object.values(assignments).includes("name");
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{ti.mapping.hint}</p>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" aria-label={ti.mapping.tableLabel}>
          <thead className="bg-surface-2">
            <tr>
              <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ti.mapping.source}
              </th>
              <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ti.mapping.sample}
              </th>
              <th scope="col" className="h-9 w-72 px-3 text-start text-meta font-semibold text-muted-foreground">
                {ti.mapping.target}
              </th>
            </tr>
          </thead>
          <tbody>
            {analysis.headers.map((h) => (
              <tr key={h} className="border-t" data-testid="mapping-row">
                <td className="px-3 py-1.5 font-medium" dir="auto">
                  {h}
                </td>
                <td className="max-w-56 truncate px-3 py-1.5 text-muted-foreground" dir="auto">
                  {cellText(first[h]) || "—"}
                </td>
                <td className="px-3 py-1.5">
                  <SimpleSelect
                    size="sm"
                    label={ti.mapping.selectLabel(h)}
                    value={assignments[h] ?? null}
                    noneLabel={ti.mapping.ignore}
                    onChange={(v) => onAssign(h, v)}
                    options={options}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted-foreground tabular">{ti.mapping.mapped(mapped)}</span>
        {hasName ? (
          <StatusChip tone="ok" icon={CircleCheck} label={ti.mapping.nameHint} />
        ) : nameError ? (
          <p role="alert" className="flex items-center gap-1.5 rounded-md bg-bad-soft px-2 py-1 text-bad">
            <CircleAlert className="size-4" aria-hidden />
            {ti.mapping.nameMissing}
          </p>
        ) : (
          <StatusChip tone="warn" icon={TriangleAlert} label={ti.mapping.nameHint} />
        )}
      </div>
    </div>
  );
}

function CountTile({ label, value, tone }: { label: string; value: number; tone?: "ok" | "bad" }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-32 flex-1 flex-col gap-1 rounded-lg border bg-card p-3">
      <span className="text-meta text-muted-foreground">{label}</span>
      <span
        className={cn("text-section font-semibold tabular", tone === "ok" && "text-ok", tone === "bad" && value > 0 && "text-bad")}
      >
        {formatNumber(value)}
      </span>
    </div>
  );
}

function SubTable({ title, label, children, empty }: { title: string; label: string; children: ReactNode; empty: string | null }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h4 id={id} className="text-sm font-semibold">
        {title}
      </h4>
      {empty ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="max-h-80 overflow-auto rounded-lg border">
          <table className="w-full text-sm" aria-label={label}>
            {children}
          </table>
        </div>
      )}
    </section>
  );
}

const TH = "sticky top-0 h-9 bg-surface-2 px-3 text-start text-meta font-semibold text-muted-foreground";

/** Step 5: counts, validation warnings and duplicate rows with a decision per row. */
export function StepPreview({
  analysis,
  preview,
  pending,
  error,
  onRetry,
  chosen,
  onDecision,
  mode,
  previewMode,
}: {
  analysis: ImportAnalysis;
  preview: ImportPreview | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  chosen: Record<string, ImportDecision>;
  onDecision: (row: number, d: ImportDecision) => void;
  mode: ImportMode;
  previewMode: ImportMode;
}) {
  if (pending) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <p className="text-sm text-muted-foreground">{ti.preview.running}</p>
        <div className="flex gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 flex-1" />
          ))}
        </div>
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (!preview) return null;

  const fieldLabel = (key: string | null) =>
    key ? (analysis.target_fields.find((f) => f.key === key)?.label_ar ?? key) : "—";
  const warnings = preview.warnings.slice(0, MAX_WARNINGS);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-3">
        <CountTile label={ti.preview.rowsDetected} value={preview.rows_detected} />
        <CountTile label={ti.preview.valid} value={preview.valid} tone="ok" />
        <CountTile label={ti.preview.rejected} value={preview.rejected} tone="bad" />
      </div>

      <SubTable title={ti.preview.warningsTitle} label={ti.preview.warningsLabel} empty={preview.warnings.length ? null : ti.preview.noWarnings}>
        <thead>
          <tr>
            <th scope="col" className={cn(TH, "w-20")}>
              {ti.preview.row}
            </th>
            <th scope="col" className={cn(TH, "w-48")}>
              {ti.preview.field}
            </th>
            <th scope="col" className={TH}>
              {ti.preview.message}
            </th>
          </tr>
        </thead>
        <tbody>
          {warnings.map((w, i) => (
            <tr key={`${w.row}-${w.code}-${i}`} className="border-t" data-testid="warning-row">
              <td className="px-3 py-1.5 tabular">{w.row}</td>
              <td className="px-3 py-1.5">{fieldLabel(w.field)}</td>
              <td className="px-3 py-1.5" dir="auto">
                {w.message_ar}
              </td>
            </tr>
          ))}
          {preview.warnings.length > MAX_WARNINGS ? (
            <tr className="border-t">
              <td colSpan={3} className="px-3 py-1.5 text-muted-foreground">
                {ti.preview.more(preview.warnings.length - MAX_WARNINGS)}
              </td>
            </tr>
          ) : null}
        </tbody>
      </SubTable>

      <div className="flex flex-col gap-1">
        <SubTable
          title={ti.preview.duplicatesTitle}
          label={ti.preview.duplicatesLabel}
          empty={preview.duplicates.length ? null : ti.preview.noDuplicates}
        >
          <thead>
            <tr>
              <th scope="col" className={cn(TH, "w-20")}>
                {ti.preview.row}
              </th>
              <th scope="col" className={TH}>
                {ti.preview.name}
              </th>
              <th scope="col" className={TH}>
                {ti.preview.matches}
              </th>
              <th scope="col" className={cn(TH, "w-48")}>
                {ti.preview.decision}
              </th>
            </tr>
          </thead>
          <tbody>
            {preview.duplicates.map((d) => (
              <tr key={d.row} className="border-t align-top" data-testid="duplicate-row">
                <td className="px-3 py-2 tabular">{d.row}</td>
                <td className="px-3 py-2 font-medium" dir="auto">
                  {d.name}
                </td>
                <td className="px-3 py-2">
                  <ul className="flex flex-col gap-1">
                    {d.matches.map((m) => (
                      <li key={`${m.company_id}-${m.reason}`} className="flex flex-wrap items-center gap-2">
                        <Link to={`/companies/${encodeURIComponent(m.company_id)}`} className="text-brand hover:underline" dir="auto">
                          {m.name}
                        </Link>
                        <StatusChip
                          tone={m.strength === "strong" ? "warn" : "info"}
                          icon={m.strength === "strong" ? ShieldCheck : CircleHelp}
                          label={ti.preview.strength[m.strength] ?? m.strength}
                        />
                        <span className="text-meta text-muted-foreground">{ti.preview.reasons[m.reason] ?? m.reason}</span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="px-3 py-2">
                  <SimpleSelect
                    size="sm"
                    label={ti.preview.decisionLabel(d.row)}
                    value={effectiveDecision(d, chosen, mode, previewMode)}
                    onChange={(v) => {
                      const dec = DECISIONS.find((x) => x === v);
                      if (dec) onDecision(d.row, dec);
                    }}
                    options={DECISIONS.map((x) => ({ value: x, label: ti.preview.decisions[x] ?? x }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </SubTable>
        {preview.duplicates.length ? <p className="text-meta text-muted-foreground">{ti.preview.duplicatesHint}</p> : null}
      </div>
    </div>
  );
}

/** Step 6: mode, optional tag, audit-sheet merge; the commit runs from the wizard's primary button. */
export function StepCommit({
  analysis,
  mode,
  onMode,
  tag,
  onTag,
  merge,
  onMerge,
  error,
}: {
  analysis: ImportAnalysis;
  mode: ImportMode;
  onMode: (m: ImportMode) => void;
  tag: string;
  onTag: (t: string) => void;
  merge: boolean;
  onMerge: (v: boolean) => void;
  error: string | null;
}) {
  const group = useId();
  const audit = auditSheetNames(analysis);
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">{ti.commit.modeLabel}</legend>
        {MODES.map((m) => (
          <label
            key={m}
            className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-surface-2/60 has-[:checked]:border-primary has-[:checked]:bg-brand-soft has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
          >
            <input
              type="radio"
              name={group}
              value={m}
              checked={mode === m}
              onChange={() => onMode(m)}
              className="mt-1 size-4 accent-primary"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{ti.commit.modes[m]}</span>
              <span className="text-meta text-muted-foreground">{ti.commit.modeHints[m]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field label={ti.commit.tag} hint={ti.commit.tagHint} className="max-w-sm">
        {(id) => <Input id={id} value={tag} maxLength={100} onChange={(e) => onTag(e.target.value)} className="bidi-auto" />}
      </Field>
      {audit.length ? (
        <label className="flex items-center justify-between gap-4 rounded-lg border p-3">
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">{ti.commit.merge}</span>
            <span className="text-meta text-muted-foreground">{ti.commit.mergeHint(audit.join("، "))}</span>
          </span>
          <Switch checked={merge} onCheckedChange={onMerge} />
        </label>
      ) : null}
      <p className="flex items-center gap-2 text-meta text-muted-foreground">
        <ShieldCheck className="size-4" aria-hidden />
        {ti.commit.backupNote}
      </p>
      {error ? (
        <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Result card after the commit. */
export function CommitSummary({ result, onRestart }: { result: ImportCommit; onRestart: () => void }) {
  const items: [string, number][] = [
    [ti.summary.imported, result.rows_imported],
    [ti.summary.updated, result.rows_updated],
    [ti.summary.skipped, result.rows_skipped],
    [ti.summary.rejected, result.rows_rejected],
    [ti.summary.contacts, result.contacts_created],
    [ti.summary.channels, result.channels_created],
    [ti.summary.tagged, result.tagged],
  ];
  if (result.enriched_from_audit) items.push([ti.summary.enriched, result.enriched_from_audit]);
  return (
    <section aria-labelledby="import-summary" className="flex flex-col gap-4" data-testid="import-summary">
      <h4 id="import-summary" className="flex items-center gap-2 text-title font-semibold">
        <CircleCheck className="size-5 text-ok" aria-hidden />
        {ti.summary.title}
      </h4>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-1 rounded-lg border bg-card p-3">
            <dt className="text-meta text-muted-foreground">{label}</dt>
            <dd className="text-section font-semibold tabular">{formatNumber(value)}</dd>
          </div>
        ))}
      </dl>
      {result.backup_path ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{ti.summary.backup}:</span>
          <Ltr className="font-mono text-meta break-all">{result.backup_path}</Ltr>
        </p>
      ) : null}
      {result.warnings.length ? (
        <p className="flex items-center gap-2 text-sm text-warn">
          <TriangleAlert className="size-4" aria-hidden />
          {ti.summary.warnings(result.warnings.length)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button onClick={onRestart}>{ti.wizard.restart}</Button>
        <Button asChild variant="outline">
          <Link to="/companies">{ti.summary.openCompanies}</Link>
        </Button>
      </div>
    </section>
  );
}
