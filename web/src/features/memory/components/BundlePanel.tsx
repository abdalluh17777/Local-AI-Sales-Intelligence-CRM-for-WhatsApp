import { ChevronDown, Layers, Lock } from "lucide-react";
import { useState } from "react";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useMemoryBundle, type BundleParams } from "@/features/memory/api";
import { tm } from "@/features/memory/i18n";
import { BUNDLE_JOBS, manifestRow, type ManifestRow } from "@/features/memory/model";
import { CompanyPicker, type PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import { Field, Panel, SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object") : [];

function TokenMeter({ tokens, budget }: { tokens: number; budget: number }) {
  const ratio = budget > 0 ? tokens / budget : 0;
  const over = ratio > 1;
  return (
    <div className="flex flex-col gap-1.5" data-testid="bundle-meter">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{tm.tokens}</span>
        <span className="tabular text-muted-foreground">{tm.tokensOf(formatNumber(tokens), formatNumber(budget))}</span>
      </div>
      <div
        role="meter"
        aria-label={tm.tokens}
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={tokens}
        aria-valuetext={tm.tokensOf(formatNumber(tokens), formatNumber(budget))}
        className={cn("h-2.5 overflow-hidden rounded-full", over ? "bg-warn-soft" : "bg-brand-soft")}
      >
        <div className={cn("h-full rounded-full", over ? "bg-warn" : "bg-primary")} style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} />
      </div>
      {over ? <p className="text-meta text-warn">{tm.overBudget}</p> : null}
    </div>
  );
}

function ManifestTable({ rows, label, testId }: { rows: ManifestRow[]; label: string; testId: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table aria-label={label} className="w-full border-collapse text-sm" data-testid={testId}>
        <thead>
          <tr>
            {[tm.col.group, tm.col.title, tm.col.kind, tm.col.priority, tm.col.tokens].map((h) => (
              <th key={h} scope="col" className="h-9 border-b bg-surface-2 px-3 text-start text-meta font-semibold whitespace-nowrap text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b align-top last:border-0" data-testid={`${testId}-row`}>
              <td className="px-3 py-2 whitespace-nowrap">{labelOf(tm.groups, r.group)}</td>
              <td className="min-w-48 px-3 py-2">
                <span className="flex items-center gap-1.5" dir="auto">
                  {r.protected ? <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label={tm.protectedBlock} /> : null}
                  {r.title || wa.common.none}
                </span>
                {r.key || r.reason ? (
                  <span className="mt-0.5 flex flex-wrap gap-x-3 text-meta text-muted-foreground">
                    {r.key ? <bdi dir="ltr">{r.key}</bdi> : null}
                    {r.reason ? (
                      <span dir="auto">
                        {tm.col.reason}: {r.reason}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </td>
              <td className="px-3 py-2 whitespace-nowrap">{r.kind ? (wa.memoryKind[r.kind] ?? labelOf(tm.blockKind, r.kind)) : wa.common.none}</td>
              <td className="px-3 py-2 tabular">{r.priority ?? wa.common.none}</td>
              <td className="px-3 py-2 tabular">{formatNumber(r.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** «ما الذي يقرأه النموذج»: GET /api/memory/bundle — tokens vs budget, wanted tags, manifest, dropped, full text. */
export function BundlePanel() {
  const [job, setJob] = useState<string>("objection_answer");
  const [company, setCompany] = useState<PickedCompany | null>(null);
  const [question, setQuestion] = useState("");
  const [params, setParams] = useState<BundleParams | null>(null);
  const bundle = useMemoryBundle(params);
  const showSkeleton = useDelayedFlag(params !== null && bundle.isPending);

  const data = bundle.data;
  const manifest = records(data?.manifest).map(manifestRow);
  const dropped = records(data?.dropped).map(manifestRow);
  const wanted = Array.isArray(data?.wanted_tags) ? data.wanted_tags : [];

  return (
    <Panel title={tm.bundleTitle} description={tm.bundleDescription} testId="memory-bundle">
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const next: BundleParams = { job, company_id: company?.id ?? null, question: question.trim() };
          if (params && JSON.stringify(params) === JSON.stringify(next)) void bundle.refetch();
          else setParams(next);
        }}
      >
        <Field label={tm.job}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={job}
              onChange={(v) => setJob(v ?? "objection_answer")}
              options={optionsOf(tm.jobs, [...BUNDLE_JOBS])}
              testId="bundle-job"
            />
          )}
        </Field>
        <Field label={tm.askCompany}>{(id) => <CompanyPicker id={id} value={company} onChange={setCompany} />}</Field>
        <Field label={tm.bundleQuestion} className="sm:col-span-2">
          {(id) => <Input id={id} dir="auto" value={question} onChange={(e) => setQuestion(e.target.value)} data-testid="bundle-question" />}
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" disabled={bundle.isFetching} data-testid="bundle-submit">
            <Layers aria-hidden />
            {bundle.isFetching ? tm.showing : tm.show}
          </Button>
        </div>
      </form>

      <div className="mt-4 flex flex-col gap-4" aria-live="polite">
        {params === null ? null : bundle.isPending ? (
          showSkeleton ? (
            <div className="flex flex-col gap-2" aria-busy>
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : null
        ) : bundle.isError ? (
          <ErrorState error={bundle.error} onRetry={() => void bundle.refetch()} />
        ) : data ? (
          <div className="flex flex-col gap-4" data-testid="bundle-result">
            <TokenMeter tokens={typeof data.tokens === "number" ? data.tokens : 0} budget={typeof data.budget === "number" ? data.budget : 0} />
            {wanted.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-meta font-semibold text-muted-foreground">{tm.wantedTags}</span>
                {wanted.map((t) => (
                  <span key={t} className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta" dir="auto">
                    {t}
                  </span>
                ))}
              </div>
            ) : null}
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{tm.manifest}</h3>
              {manifest.length ? (
                <ManifestTable rows={manifest} label={tm.manifest} testId="bundle-manifest" />
              ) : (
                <p className="text-sm text-muted-foreground">{tm.emptyManifest}</p>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{tm.dropped}</h3>
              {dropped.length ? (
                <ManifestTable rows={dropped} label={tm.dropped} testId="bundle-dropped" />
              ) : (
                <p className="text-sm text-muted-foreground">{tm.noDropped}</p>
              )}
            </section>
            <details className="group rounded-lg border" data-testid="bundle-text">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-semibold">
                <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
                {tm.fullText}
              </summary>
              <pre className="max-h-[60vh] overflow-auto border-t bg-surface-2 p-3 font-sans text-sm leading-[1.7] whitespace-pre-wrap" dir="auto">
                {data.text}
              </pre>
              {data.messages_text ? (
                <>
                  <p className="border-t px-3 pt-2 text-meta font-semibold text-muted-foreground">{tm.messagesText}</p>
                  <pre className="max-h-[40vh] overflow-auto bg-surface-2 p-3 font-sans text-sm leading-[1.7] whitespace-pre-wrap" dir="auto">
                    {data.messages_text}
                  </pre>
                </>
              ) : null}
            </details>
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
