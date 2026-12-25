// Additions to الإعدادات › الذكاء الاصطناعي: model status details (GET /api/ai/status), job statistics
// (GET /api/ai/jobs, admin) and a quick proofread test with its latency.

import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Loader2 } from "lucide-react";

import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/features/auth/api";
import { tai } from "@/features/settings/ai/i18n";
import { useProofread } from "@/features/shared-wa/api";
import { AiUnavailable } from "@/features/shared-wa/components/AiCard";
import { Panel } from "@/features/shared-wa/components/form";
import { DiffText } from "@/features/shared-wa/components/ProofreadPanel";
import { wa } from "@/features/shared-wa/i18n";
import type { AiJobs, AiStatus, ProofreadOutput } from "@/features/shared-wa/types";
import { api } from "@/lib/api/client";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

const aiKeys = { status: ["ai", "status"] as const, jobs: ["ai", "jobs"] as const };

function useAiStatus() {
  return useQuery({
    queryKey: aiKeys.status,
    queryFn: ({ signal }) => api.get<AiStatus>("/api/ai/status", { signal }),
    refetchInterval: 30_000,
    meta: { silent: true },
  });
}

function useAiJobs(enabled: boolean) {
  return useQuery({
    queryKey: aiKeys.jobs,
    queryFn: ({ signal }) => api.get<AiJobs>("/api/ai/jobs", { query: { limit: 1 }, signal }),
    enabled,
    meta: { silent: true },
  });
}

const val = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const yesNo = (v: unknown) => (v === true ? tai.yes : v === false ? tai.no : "—");
const ms = (v: unknown) => {
  const n = val(v);
  return n === null ? "—" : wa.common.latency(n);
};

export function AiStatusCard() {
  const status = useAiStatus();
  const skeleton = useDelayedFlag(status.isPending);
  const o = (status.data?.ollama ?? {}) as Record<string, unknown>;
  const gpu = val(o.gpu_percent);
  const vram = val(o.vram_gb);
  const message = typeof o.message_ar === "string" ? o.message_ar : null;
  const warning = typeof o.warning_ar === "string" ? o.warning_ar : null;
  // The keeper loads the model at start-up and pings it every 10 minutes (GET /api/ai/status `keeper`).
  const keeper = status.data?.keeper ?? null;
  const warmedAt = keeper?.warmed_at ?? text(o.warmed_at);
  const lastPingAt = keeper?.last_ping_at ?? text(o.last_ping_at);
  const keepLoaded = keeper ? keeper.keep_loaded : o.keep_loaded;
  const chipTone =
    warning || o.status === "error" ? "bad" : o.loading === true ? "warn" : o.loaded === true ? "ok" : "neutral";
  return (
    <Panel title={tai.statusTitle} description={tai.statusDescription} testId="ai-status">
      {status.isPending ? (
        skeleton ? <Skeleton className="h-24 w-full" /> : null
      ) : status.isError ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <div className="flex flex-col gap-3">
          {message || warning ? (
            <div className="flex flex-wrap items-center gap-2">
              {message ? <StatusChip tone={chipTone} label={message} /> : null}
              {warning ? <p className="text-sm text-bad">{warning}</p> : null}
            </div>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-meta text-muted-foreground">{tai.enabled}</dt>
              <dd>{status.data.enabled ? tai.enabledOn : tai.enabledOff}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.model}</dt>
              <dd>
                <Ltr>{status.data.model}</Ltr>
              </dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.ollama}</dt>
              <dd>
                <Ltr>{typeof o.ollama === "string" ? o.ollama : "—"}</Ltr>
              </dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.installed}</dt>
              <dd>{yesNo(o.installed)}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.loaded}</dt>
              <dd>{yesNo(o.loaded)}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.gpu}</dt>
              <dd className="tabular">{gpu === null ? "—" : formatPercent(gpu / 100)}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.vram}</dt>
              <dd className="tabular">{vram === null ? "—" : tai.gb(formatNumber(vram))}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.autoHooks}</dt>
              <dd>{yesNo(status.data.auto_hooks)}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.keepLoaded}</dt>
              <dd>{yesNo(keepLoaded)}</dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.warmedAt}</dt>
              <dd className="tabular" data-testid="ai-warmed-at">
                {warmedAt ? formatDateTime(warmedAt) : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-meta text-muted-foreground">{tai.lastPingAt}</dt>
              <dd className="tabular" data-testid="ai-last-ping-at">
                {lastPingAt ? formatDateTime(lastPingAt) : "—"}
              </dd>
            </div>
          </dl>
          {gpu !== null ? (
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={gpu} aria-label={tai.gpu}>
              <div className={gpu >= 100 ? "h-full bg-ok" : "h-full bg-bad"} style={{ width: `${Math.min(100, gpu)}%` }} />
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

type Stats = Record<string, Record<string, unknown>>;

export function AiJobsCard() {
  const isAdmin = useCurrentUser()?.role === "admin";
  const jobs = useAiJobs(isAdmin);
  const status = useAiStatus();
  const stats: Stats = (isAdmin ? jobs.data?.stats : status.data?.latency) ?? {};
  const rows = Object.entries(stats).sort(([a], [b]) => a.localeCompare(b));
  const loading = isAdmin ? jobs.isPending : status.isPending;
  return (
    <Panel title={tai.jobsTitle} description={isAdmin ? tai.jobsDescription : tai.adminOnlyJobs} testId="ai-jobs" bodyClassName="p-0 pb-2">
      {loading ? (
        <div className="p-4">
          <Skeleton className="h-20 w-full" />
        </div>
      ) : isAdmin && jobs.isError ? (
        <div className="p-4">
          <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />
        </div>
      ) : rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{tai.noJobs}</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={tai.jobsTable} className="w-full text-sm">
            <thead>
              <tr className="border-y bg-surface-2 text-meta text-muted-foreground">
                <th scope="col" className="h-9 px-4 text-start font-semibold">{tai.kind}</th>
                <th scope="col" className="px-3 text-start font-semibold">{tai.count}</th>
                <th scope="col" className="px-3 text-start font-semibold">{tai.done}</th>
                <th scope="col" className="px-3 text-start font-semibold">{tai.failed}</th>
                <th scope="col" className="px-3 text-start font-semibold">{tai.p50}</th>
                <th scope="col" className="px-3 text-start font-semibold">{tai.p95}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([kind, s]) => {
                const failed = val(s.failed) ?? 0;
                return (
                  <tr key={kind} className="h-10 border-b last:border-0">
                    <td className="px-4">
                      {tai.kinds[kind] ?? kind}
                      <span className="ms-2 text-meta text-faint">
                        <bdi dir="ltr">{kind}</bdi>
                      </span>
                    </td>
                    <td className="px-3 tabular">{formatNumber(val(s.count))}</td>
                    <td className="px-3 tabular">{formatNumber(val(s.done))}</td>
                    <td className="px-3 tabular">{failed > 0 ? <span className="font-semibold text-bad">{formatNumber(failed)}</span> : formatNumber(failed)}</td>
                    <td className="px-3 tabular">{ms(s.p50_ms)}</td>
                    <td className="px-3 tabular">{ms(s.p95_ms)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export function AiQuickTestCard() {
  const proofread = useProofread();
  const output = proofread.data?.output as ProofreadOutput | undefined;
  const latency = proofread.data?.job.latency_ms ?? null;
  return (
    <Panel
      title={tai.testTitle}
      description={tai.testDescription}
      testId="ai-quick-test"
      actions={
        <Button variant="outline" onClick={() => proofread.mutate({ text: tai.testSample, purpose: "reply" })} disabled={proofread.isPending}>
          {proofread.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <FlaskConical aria-hidden />}
          {proofread.isPending ? tai.testRunning : tai.testRun}
        </Button>
      }
    >
      <p className="rounded-lg bg-surface-2 p-3 text-sm" dir="auto">
        {tai.testSample}
      </p>
      {proofread.isError ? <AiUnavailable error={proofread.error} className="mt-3" onRetry={() => proofread.mutate({ text: tai.testSample, purpose: "reply" })} /> : null}
      {output ? (
        <div className="mt-3 flex flex-col gap-2" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone="ok" label={tai.testOk(latency ? wa.common.latency(latency) : "—")} />
            <span className="text-meta text-muted-foreground">{tai.testChanges(output.changes?.length ?? 0)}</span>
          </div>
          {output.diff?.length ? <DiffText diff={output.diff} className="text-sm" /> : null}
        </div>
      ) : null}
    </Panel>
  );
}
