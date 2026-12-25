import { BookOpen, Building, Plus, Search } from "lucide-react";
import { Link } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PriorityBadge, VerifiedBadge } from "@/features/memory/components/badges";
import { tm } from "@/features/memory/i18n";
import { groupByKind, KIND_ORDER } from "@/features/memory/model";
import { SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { MemoryDoc } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface MemoryListProps {
  docs: MemoryDoc[] | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  selectedId: string | null;
  q: string;
  onQ: (q: string) => void;
  kind: string | null;
  onKind: (kind: string | null) => void;
  /** Query string kept on the document links (?q=&kind=). */
  linkSearch: string;
  now: number;
  className?: string;
}

/** Start side of the screen: search, kind filter and the documents grouped by kind. */
export function MemoryList({ docs, loading, error, onRetry, selectedId, q, onQ, kind, onKind, linkSearch, now, className }: MemoryListProps) {
  const showSkeleton = useDelayedFlag(loading && !docs);
  const groups = groupByKind(docs ?? []);
  const filtered = Boolean(q.trim() || kind);
  return (
    <section aria-label={tm.listLabel} className={cn("flex min-w-0 flex-col gap-3", className)} data-testid="memory-list">
      <div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            data-page-search
            type="search"
            value={q}
            onChange={(e) => onQ(e.target.value)}
            placeholder={tm.searchPlaceholder}
            aria-label={tm.searchLabel}
            className="h-9 ps-8 bidi-auto"
          />
        </div>
        <SimpleSelect
          value={kind}
          onChange={onKind}
          options={optionsOf(wa.memoryKind, [...KIND_ORDER])}
          noneLabel={tm.allKinds}
          label={tm.kindFilter}
          className="sm:w-40 lg:w-full xl:w-40"
          testId="memory-kind-filter"
        />
      </div>

      {error && !docs ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : loading && !docs ? (
        showSkeleton ? (
          <div className="flex flex-col gap-2" aria-busy>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : null
      ) : groups.length === 0 ? (
        filtered ? (
          <EmptyState compact icon={Search} title={tm.noMatches} />
        ) : (
          <EmptyState
            compact
            icon={BookOpen}
            title={tm.empty}
            description={tm.emptyHint}
            action={
              <Button asChild size="sm">
                <Link to="/memory/new">
                  <Plus aria-hidden />
                  {tm.newDoc}
                </Link>
              </Button>
            }
          />
        )
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((g) => (
            <section key={g.kind} aria-labelledby={`memory-kind-${g.kind}`} data-kind={g.kind} data-testid="memory-group">
              <h2 id={`memory-kind-${g.kind}`} className="mb-1.5 flex items-center gap-2 text-meta font-semibold text-muted-foreground">
                {labelOf(wa.memoryKind, g.kind)}
                <span className="rounded-sm bg-surface-2 px-1.5 tabular">{formatNumber(g.docs.length)}</span>
              </h2>
              <ul className="flex flex-col gap-1.5">
                {g.docs.map((d) => {
                  const selected = d.id === selectedId;
                  const tags = d.tags ?? [];
                  return (
                    <li key={d.id}>
                      <Link
                        to={`/memory/${encodeURIComponent(d.id)}${linkSearch}`}
                        aria-current={selected ? "page" : undefined}
                        data-testid="memory-row"
                        data-id={d.id}
                        className={cn(
                          "flex flex-col gap-1.5 rounded-lg border bg-card px-3 py-2 transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          selected && "border-brand/40 bg-brand-soft ring-2 ring-brand/30 hover:bg-brand-soft",
                        )}
                      >
                        <span className="flex min-w-0 items-start justify-between gap-2">
                          <span className="min-w-0 text-sm font-medium text-foreground" dir="auto">
                            {d.title}
                          </span>
                          <PriorityBadge priority={d.priority} />
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <VerifiedBadge verifiedOn={d.verified_on} now={now} />
                          <span className="text-meta text-muted-foreground">{labelOf(tm.origin, d.origin)}</span>
                          {d.company_id ? (
                            <span className="inline-flex items-center gap-1 text-meta text-muted-foreground">
                              <Building className="size-3" aria-hidden />
                              {tm.company}{" "}
                              {d.company_name ? <span dir="auto">{d.company_name}</span> : <bdi dir="ltr">#{d.company_id}</bdi>}
                            </span>
                          ) : null}
                          {tags.slice(0, 3).map((t) => (
                            <span key={t} className="rounded-sm bg-surface-2 px-1.5 text-meta text-muted-foreground" dir="auto">
                              {t}
                            </span>
                          ))}
                          {tags.length > 3 ? <span className="text-meta text-faint">+{formatNumber(tags.length - 3)}</span> : null}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
