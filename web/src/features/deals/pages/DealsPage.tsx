// /deals — pipeline selector, Kanban / table toggle and filters (all in the URL), the board or the table, and the
// forecast card. «صفقة جديدة» (or `n`) opens the create drawer.

import { Layers, Plus, Search, SquareKanban, Table2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { usePipelines, type BoardFilter } from "@/features/deals/api";
import { DealBoard } from "@/features/deals/components/DealBoard";
import { DealFormDrawer } from "@/features/deals/components/DealFormDrawer";
import { DealsTable } from "@/features/deals/components/DealsTable";
import { ForecastCard } from "@/features/deals/components/ForecastCard";
import { planOptions, sortPipelines, statusOptions } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { useDealsUrl, type DealsView } from "@/features/deals/params";
import { useUserOptions } from "@/features/shared-crm/api";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { MultiSelect } from "@/features/shared-crm/components/MultiSelect";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import { useDelayedFlag } from "@/lib/hooks";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

/** Search box that writes `q` to the URL 300 ms after the last keystroke. */
function SearchBox({ value, onCommit }: { value: string; onCommit: (q: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    const q = text.trim();
    if (q === value) return;
    const t = window.setTimeout(() => onCommit(q), 300);
    return () => window.clearTimeout(t);
  }, [text, value, onCommit]);
  return (
    <div className="relative w-full max-w-64">
      <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={dl.filters.search}
        aria-label={dl.filters.searchLabel}
        data-page-search
        className="bidi-auto h-8 ps-8"
        dir="auto"
      />
    </div>
  );
}

function ViewToggle({ value, onChange }: { value: DealsView; onChange: (v: DealsView) => void }) {
  const item = (v: DealsView, label: string, Icon: typeof Table2) => (
    <Button
      type="button"
      size="sm"
      variant={value === v ? "secondary" : "ghost"}
      aria-pressed={value === v}
      onClick={() => onChange(v)}
      className="h-7"
    >
      <Icon aria-hidden />
      {label}
    </Button>
  );
  return (
    <div role="group" aria-label={dl.filters.view} className="inline-flex items-center gap-0.5 rounded-md border bg-card p-0.5">
      {item("kanban", dl.filters.kanban, SquareKanban)}
      {item("table", dl.filters.table, Table2)}
    </div>
  );
}

export default function DealsPage() {
  useCrmLiveRefresh();
  const [url, setUrl] = useDealsUrl();
  const [creating, setCreating] = useState(false);
  const [searchKey, setSearchKey] = useState(0);
  useNewRecordShortcut(() => setCreating(true));

  const pipelines = usePipelines();
  const users = useUserOptions();
  const showSkeleton = useDelayedFlag(pipelines.isPending);
  const list = sortPipelines(pipelines.data);
  const pipeline = list.find((p) => p.id === url.pipeline) ?? list[0];
  const commitQ = useCallback((q: string) => setUrl({ q }), [setUrl]);

  const hasFilters = Boolean(url.owner || url.plans.length || url.status || url.q);
  const clearFilters = () => {
    setUrl({ owner: null, plans: [], status: null, q: "" });
    setSearchKey((k) => k + 1);
  };

  const boardFilter: BoardFilter = {
    pipeline_id: pipeline?.id,
    owner_user_id: url.owner ?? undefined,
    plan: url.plans.length ? url.plans : undefined,
    q: url.q || undefined,
  };

  let content;
  if (pipelines.isPending) {
    content = showSkeleton ? (
      <div className="flex gap-3 overflow-hidden" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-72 w-72 shrink-0" />
        ))}
      </div>
    ) : null;
  } else if (pipelines.isError) {
    content = <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />;
  } else if (!pipeline) {
    content = <EmptyState icon={Layers} title={dl.noPipelines} description={dl.noPipelinesHint} />;
  } else {
    content = (
      <div className="flex min-w-0 flex-col gap-4">
        {url.view === "table" ? (
          <DealsTable
            filter={{
              pipeline_id: pipeline.id,
              owner_user_id: url.owner ?? undefined,
              plan: url.plans.length ? url.plans : undefined,
              status: url.status ? [url.status] : undefined,
              q: url.q || undefined,
            }}
            sort={url.sort}
            page={url.page}
            size={url.size}
            onSort={(sort) => setUrl({ sort, page: 1 })}
            onPage={(page) => setUrl({ page })}
            onSize={(size) => setUrl({ size, page: 1 })}
          />
        ) : (
          <DealBoard filter={boardFilter} status={url.status} />
        )}
        <ForecastCard pipelineId={pipeline.id} ownerId={url.owner ?? undefined} />
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title={dl.title}
        description={dl.description}
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            {dl.newDeal}
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          {list.length ? (
            <SimpleSelect
              size="sm"
              className="w-48"
              label={dl.filters.pipeline}
              value={pipeline?.id ?? null}
              onChange={(v) => setUrl({ pipeline: v })}
              options={list.map((p) => ({ value: p.id, label: p.name }))}
            />
          ) : null}
          <ViewToggle value={url.view} onChange={(view) => setUrl({ view })} />
          <SearchBox key={searchKey} value={url.q} onCommit={commitQ} />
          <SimpleSelect
            size="sm"
            className="w-40"
            label={dl.filters.owner}
            value={url.owner}
            onChange={(v) => setUrl({ owner: v })}
            options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
            noneLabel={dl.filters.anyOwner}
          />
          <MultiSelect label={dl.filters.plan} options={planOptions} value={url.plans} onChange={(plans) => setUrl({ plans })} />
          <SimpleSelect
            size="sm"
            className="w-36"
            label={dl.filters.status}
            value={url.status}
            onChange={(v) => setUrl({ status: v === "open" || v === "won" || v === "lost" ? v : null })}
            options={statusOptions}
            noneLabel={dl.filters.allStatuses}
          />
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <X aria-hidden />
              {dl.filters.clear}
            </Button>
          ) : null}
        </div>
      </PageHeader>
      {content}
      <DealFormDrawer open={creating} onOpenChange={setCreating} defaults={{ pipeline_id: pipeline?.id ?? null }} />
    </>
  );
}
