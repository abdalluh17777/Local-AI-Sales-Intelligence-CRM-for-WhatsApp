import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useCommitImport, usePreviewImport } from "@/features/settings/import-export/api";
import { ti } from "@/features/settings/import-export/i18n";
import { CommitSummary, StepCommit, StepMapping, StepPreview } from "@/features/settings/import-export/ReviewSteps";
import { StepHeaderRow, StepSheet, StepUpload } from "@/features/settings/import-export/UploadSteps";
import {
  assign,
  assignmentsFrom,
  auditSheetNames,
  effectiveDecision,
  initialSheet,
  mappingFrom,
  parseHeaderRow,
  STEP_COUNT,
  type Assignments,
} from "@/features/settings/import-export/wizard";
import type { ImportAnalysis, ImportDecision, ImportMode } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

function StepRail({ step, finished }: { step: number; finished: boolean }) {
  return (
    <ol aria-label={ti.wizard.rail} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {ti.wizard.steps.map((label, i) => {
        const done = finished || i < step;
        const current = !finished && i === step;
        return (
          <li
            key={label}
            aria-current={current ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm",
              current && "border-primary bg-brand-soft font-semibold text-foreground",
              done && !current && "text-foreground",
              !done && !current && "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-meta tabular",
                current && "border-primary bg-primary text-primary-foreground",
                done && "border-ok bg-ok-soft text-ok",
              )}
              aria-hidden
            >
              {done ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className="min-w-0 leading-tight">{label}</span>
            {done ? <span className="sr-only">({ti.wizard.done})</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Six-step import: upload → sheet → header row → column mapping → preview/validation → commit and summary. */
export function ImportWizard() {
  const preview = usePreviewImport();
  const commit = useCommitImport();
  const [step, setStep] = useState(0);
  const [analysis, setAnalysis] = useState<ImportAnalysis | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [headerRowText, setHeaderRowText] = useState("1");
  const [assignments, setAssignments] = useState<Assignments>({});
  const [nameError, setNameError] = useState(false);
  const [mode, setMode] = useState<ImportMode>("append");
  const [previewMode, setPreviewMode] = useState<ImportMode>("append");
  const [chosen, setChosen] = useState<Record<string, ImportDecision>>({});
  const [tag, setTag] = useState("");
  const [merge, setMerge] = useState(true);

  const headerRow = parseHeaderRow(headerRowText);
  // The analysis only carries the headers of the suggested sheet and header row (API gap): elsewhere the server
  // maps automatically and validates in the preview.
  const headersKnown =
    analysis !== null &&
    sheet === analysis.suggested_sheet &&
    headerRow === analysis.suggested_header_row &&
    analysis.headers.length > 0;
  const mapping = headersKnown ? mappingFrom(assignments) : null;
  const finished = commit.data !== undefined;

  function reset() {
    preview.reset();
    commit.reset();
    setStep(0);
    setAnalysis(null);
    setSheet(null);
    setHeaderRowText("1");
    setAssignments({});
    setNameError(false);
    setMode("append");
    setPreviewMode("append");
    setChosen({});
    setTag("");
    setMerge(true);
  }

  function onAnalysed(a: ImportAnalysis) {
    preview.reset();
    commit.reset();
    setAnalysis(a);
    setSheet(initialSheet(a));
    setHeaderRowText(String(a.suggested_header_row));
    setAssignments(assignmentsFrom(a));
    setChosen({});
    setMerge(auditSheetNames(a).length > 0);
    toast.success(ti.upload.analysed(a.file_name));
    setStep(1);
  }

  function onSheet(name: string) {
    setSheet(name);
    const info = analysis?.sheets.find((s) => s.name === name);
    if (info) setHeaderRowText(String(info.header_row));
  }

  function runPreview() {
    if (!analysis || headerRow === null) return;
    preview.mutate(
      { id: analysis.import_id, sheet, header_row: headerRow, mapping, mode },
      { onSuccess: () => setPreviewMode(mode) },
    );
  }

  function runCommit() {
    if (!analysis || headerRow === null || !preview.data) return;
    const decisions: Record<string, ImportDecision> = {};
    for (const d of preview.data.duplicates) decisions[String(d.row)] = effectiveDecision(d, chosen, mode, previewMode);
    commit.mutate({
      id: analysis.import_id,
      sheet,
      header_row: headerRow,
      mapping,
      mode,
      decisions,
      tag: tag.trim() || null,
      merge_audit_sheets: auditSheetNames(analysis).length > 0 ? merge : false,
    });
  }

  const canNext =
    (step === 0 && analysis !== null) ||
    (step === 1 && sheet !== null) ||
    (step === 2 && headerRow !== null) ||
    step === 3 ||
    (step === 4 && preview.data !== undefined && !preview.isPending);

  function next() {
    if (step === 3) {
      if (headersKnown && !Object.values(assignments).includes("name")) {
        setNameError(true);
        return;
      }
      runPreview();
    }
    setStep((s) => Math.min(s + 1, STEP_COUNT - 1));
  }

  let content;
  if (commit.data) {
    content = <CommitSummary result={commit.data} onRestart={reset} />;
  } else if (step === 0 || !analysis) {
    content = <StepUpload analysis={analysis} onAnalysed={onAnalysed} />;
  } else if (step === 1) {
    content = <StepSheet analysis={analysis} sheet={sheet} onSheet={onSheet} />;
  } else if (step === 2) {
    content = (
      <StepHeaderRow
        analysis={analysis}
        headersKnown={headersKnown}
        value={headerRowText}
        onChange={setHeaderRowText}
        invalid={headerRow === null}
      />
    );
  } else if (step === 3) {
    content = (
      <StepMapping
        analysis={analysis}
        headersKnown={headersKnown}
        assignments={assignments}
        nameError={nameError}
        onAssign={(h, t) => {
          setAssignments((a) => assign(a, h, t));
          setNameError(false);
        }}
      />
    );
  } else if (step === 4) {
    content = (
      <StepPreview
        analysis={analysis}
        preview={preview.data}
        pending={preview.isPending}
        error={preview.error}
        onRetry={runPreview}
        chosen={chosen}
        onDecision={(row, d) => setChosen((c) => ({ ...c, [String(row)]: d }))}
        mode={mode}
        previewMode={previewMode}
      />
    );
  } else {
    content = (
      <StepCommit
        analysis={analysis}
        mode={mode}
        onMode={setMode}
        tag={tag}
        onTag={setTag}
        merge={merge}
        onMerge={setMerge}
        error={commit.error ? errorMessage(commit.error) : null}
      />
    );
  }

  const stepTitle = ti.wizard.steps[step] ?? "";
  return (
    <section aria-labelledby="import-wizard" className="flex flex-col gap-4 rounded-xl border bg-card p-4" data-testid="import-wizard">
      <div className="flex flex-col gap-1">
        <h3 id="import-wizard" className="text-title font-semibold">
          {ti.wizard.title}
        </h3>
      </div>
      <StepRail step={step} finished={finished} />
      {!finished ? (
        <div className="flex flex-wrap items-baseline gap-2">
          <h4 className="text-body font-semibold" data-testid="import-step-title">
            {stepTitle}
          </h4>
          <span className="text-meta text-muted-foreground tabular">{ti.wizard.stepOf(step + 1, STEP_COUNT)}</span>
        </div>
      ) : null}
      <div className="min-w-0">{content}</div>
      {!finished ? (
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <Button
            variant="outline"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0 || commit.isPending}
          >
            <ChevronRight className="ltr:rotate-180" aria-hidden />
            {ti.wizard.back}
          </Button>
          {step < STEP_COUNT - 1 ? (
            <Button onClick={next} disabled={!canNext}>
              {ti.wizard.next}
              <ChevronLeft className="ltr:rotate-180" aria-hidden />
            </Button>
          ) : (
            <Button onClick={runCommit} disabled={commit.isPending || !preview.data}>
              {commit.isPending ? ti.commit.running : ti.commit.run}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}
