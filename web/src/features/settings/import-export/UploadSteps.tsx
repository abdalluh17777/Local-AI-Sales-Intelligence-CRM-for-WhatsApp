import { FileSpreadsheet, Sparkles, TriangleAlert, Upload } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";

import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUploadImport } from "@/features/settings/import-export/api";
import { ti } from "@/features/settings/import-export/i18n";
import { auditSheetNames, cellText } from "@/features/settings/import-export/wizard";
import { Field } from "@/features/shared-crm/components/bits";
import type { ImportAnalysis } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Step 1: drag-and-drop zone plus a file button (.xlsx) → POST /api/imports/upload. */
export function StepUpload({ analysis, onAnalysed }: { analysis: ImportAnalysis | null; onAnalysed: (a: ImportAnalysis) => void }) {
  const upload = useUploadImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  function send(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setLocalError(ti.upload.notXlsx);
      upload.reset();
      return;
    }
    setLocalError(null);
    upload.mutate(file, { onSuccess: onAnalysed });
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    send(e.dataTransfer.files[0]);
  }

  const error = localError ?? (upload.error ? errorMessage(upload.error) : null);
  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        data-testid="import-dropzone"
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
          dragging ? "border-primary bg-brand-soft" : "bg-surface-2/40",
        )}
      >
        <span className="flex size-12 items-center justify-center rounded-full bg-card text-muted-foreground">
          <FileSpreadsheet className="size-6" strokeWidth={1.75} aria-hidden />
        </span>
        <p className="font-medium">{ti.upload.drop}</p>
        <span className="text-meta text-muted-foreground">{ti.upload.or}</span>
        <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={upload.isPending}>
          <Upload aria-hidden />
          {ti.upload.choose}
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-label={ti.upload.input}
          tabIndex={-1}
          className="sr-only"
          onChange={(e) => {
            send(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <p className="max-w-md text-meta text-muted-foreground">{ti.upload.hint}</p>
      </div>
      <div aria-live="polite" className="min-h-5 text-sm">
        {upload.isPending && fileName ? <span className="text-muted-foreground">{ti.upload.uploading(fileName)}</span> : null}
        {!upload.isPending && !error && analysis ? (
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground">{ti.upload.file}:</span>
            <span className="font-medium" dir="auto">
              {analysis.file_name}
            </span>
          </span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Step 2: the workbook's sheets (suggested one pre-selected; sheets without a company-name column flagged). */
export function StepSheet({ analysis, sheet, onSheet }: { analysis: ImportAnalysis; sheet: string | null; onSheet: (name: string) => void }) {
  const group = useId();
  const audit = auditSheetNames(analysis);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{ti.sheet.hint}</p>
      <div role="radiogroup" aria-label={ti.sheet.groupLabel} className="flex flex-col gap-2">
        {analysis.sheets.map((s) => (
          <label
            key={s.name}
            className={cn(
              "flex cursor-pointer flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors hover:bg-surface-2/60",
              "has-[:checked]:border-primary has-[:checked]:bg-brand-soft has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
            )}
          >
            <input
              type="radio"
              name={group}
              value={s.name}
              checked={sheet === s.name}
              onChange={() => onSheet(s.name)}
              className="size-4 accent-primary"
            />
            <span className="font-medium" dir="auto">
              {s.name}
            </span>
            {s.name === analysis.suggested_sheet ? <StatusChip tone="info" icon={Sparkles} label={ti.sheet.suggested} /> : null}
            {!s.has_name ? <StatusChip tone="warn" icon={TriangleAlert} label={ti.sheet.noName} /> : null}
            <span className="ms-auto flex gap-3 text-meta text-muted-foreground tabular">
              <span>{ti.sheet.rows(formatNumber(s.rows))}</span>
              <span>{ti.sheet.cols(formatNumber(s.cols))}</span>
              <span>{ti.sheet.score(formatNumber(Math.round(s.score * 10) / 10))}</span>
            </span>
          </label>
        ))}
      </div>
      {audit.length ? (
        <p className="text-sm text-muted-foreground">
          {ti.sheet.auditSheets}{" "}
          {audit.map((n) => (
            <span key={n} className="ms-1 rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta" dir="auto">
              {n}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** Sample rows of the suggested sheet/header row, as the analysis returns them. */
export function SampleTable({ analysis }: { analysis: ImportAnalysis }) {
  const rows = analysis.sample_rows.slice(0, 5);
  if (!rows.length || !analysis.headers.length) return <p className="text-sm text-muted-foreground">{ti.header.noSample}</p>;
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border">
      <table className="w-full text-sm" aria-label={ti.header.previewLabel}>
        <thead className="bg-surface-2">
          <tr>
            <th scope="col" className="h-9 px-3 text-start text-meta font-semibold text-muted-foreground">
              {ti.header.row}
            </th>
            {analysis.headers.map((h) => (
              <th key={h} scope="col" className="h-9 max-w-48 truncate px-3 text-start text-meta font-semibold text-muted-foreground" dir="auto">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t">
              <td className="h-9 px-3 text-meta text-muted-foreground tabular">
                {typeof r._row === "number" ? r._row : analysis.suggested_header_row + i + 1}
              </td>
              {analysis.headers.map((h) => (
                <td key={h} className="h-9 max-w-48 truncate px-3 whitespace-nowrap" dir="auto">
                  {cellText(r[h])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Step 3: header row number (suggested pre-filled) with sample rows when the server has them. */
export function StepHeaderRow({
  analysis,
  headersKnown,
  value,
  onChange,
  invalid,
}: {
  analysis: ImportAnalysis;
  headersKnown: boolean;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Field label={ti.header.label} hint={ti.header.hint} error={invalid ? ti.header.invalid : undefined} className="max-w-xs">
        {(id) => (
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={1}
            max={1000}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="tabular"
          />
        )}
      </Field>
      <section aria-labelledby="import-sample" className="flex flex-col gap-2">
        <h4 id="import-sample" className="text-sm font-semibold">
          {ti.header.previewTitle}
        </h4>
        {headersKnown ? (
          <SampleTable analysis={analysis} />
        ) : (
          <p className="rounded-lg border bg-surface-2 px-3 py-2 text-sm text-muted-foreground">{ti.header.previewUnavailable}</p>
        )}
      </section>
    </div>
  );
}
