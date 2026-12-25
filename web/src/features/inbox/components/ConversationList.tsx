import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { ListFilter, MessageCircleWarning, MessageSquareDashed, Search, UserRoundSearch, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { NameOrPhone } from "@/components/PhoneText";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import { useUnknownCount, type InboxFilters } from "@/features/inbox/api";
import { ti } from "@/features/inbox/i18n";
import { conversationTitle, isOutbound, listTime } from "@/features/inbox/utils";
import { useUserOptions, useWaAccounts } from "@/features/shared-wa/api";
import { ConversationStateChip, IntentChip, MessageTicks, NeedsAttentionBadge } from "@/features/shared-wa/components/chips";
import { SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { Conversation, Page } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface ConversationListProps {
  query: UseInfiniteQueryResult<InfiniteData<Page<Conversation>>>;
  items: Conversation[];
  filters: InboxFilters;
  search: string;
  onSearch: (q: string) => void;
  onFilters: (patch: Partial<InboxFilters>) => void;
  selectedId?: string;
  cursorId?: string;
  /** Query string kept on row links (filters). */
  linkSearch: string;
  className?: string;
}

function FilterPopover({ filters, onFilters }: { filters: InboxFilters; onFilters: (p: Partial<InboxFilters>) => void }) {
  const accounts = useWaAccounts();
  const users = useUserOptions();
  const active = [filters.account_id, filters.state, filters.intent, filters.assigned_user_id].filter(Boolean).length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-testid="inbox-filters">
          <ListFilter aria-hidden />
          {active ? ti.filtersActive(active) : ti.filters}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-3">
        <SimpleSelect
          label={ti.account}
          value={filters.account_id ?? null}
          noneLabel={ti.allAccounts}
          onChange={(v) => onFilters({ account_id: v ?? undefined })}
          options={(accounts.data ?? []).map((a) => ({ value: a.id, label: a.label }))}
          testId="filter-account"
        />
        <SimpleSelect
          label={ti.state}
          value={filters.state ?? null}
          noneLabel={ti.allStates}
          onChange={(v) => onFilters({ state: v ?? undefined })}
          options={optionsOf(wa.conversationState)}
          testId="filter-state"
        />
        <SimpleSelect
          label={ti.intent}
          value={filters.intent ?? null}
          noneLabel={ti.allIntents}
          onChange={(v) => onFilters({ intent: v ?? undefined })}
          options={optionsOf(wa.intent)}
          testId="filter-intent"
        />
        <SimpleSelect
          label={ti.assigned}
          value={filters.assigned_user_id ?? null}
          noneLabel={ti.anyone}
          onChange={(v) => onFilters({ assigned_user_id: v ?? undefined })}
          options={[{ value: "me", label: ti.me }, ...(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))]}
          testId="filter-assigned"
        />
        {active ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onFilters({ account_id: undefined, state: undefined, intent: undefined, assigned_user_id: undefined })}
          >
            <X aria-hidden />
            {ti.clearFilters}
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

const SUSPECTED = "suspected_opt_out";

function Row({ c, selected, cursor, to }: { c: Conversation; selected: boolean; cursor: boolean; to: string }) {
  const last = c.last_message;
  const out = last ? isOutbound(last) : false;
  const title = conversationTitle(c);
  const attention = c.needs_attention || c.intent === SUSPECTED;
  return (
    <li>
      <Link
        to={to}
        aria-current={selected ? "true" : undefined}
        data-cursor={cursor || undefined}
        data-testid={`conv-${c.id}`}
        data-attention={attention || undefined}
        className={cn(
          "flex flex-col gap-1 border-b px-3 py-2.5 outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected && "bg-brand-soft hover:bg-brand-soft",
          cursor && !selected && "ring-2 ring-ring ring-inset",
        )}
      >
        <div className="flex items-center gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-sm", c.unread_count > 0 ? "font-semibold text-foreground" : "font-medium")}>
            <NameOrPhone value={title} />
          </span>
          <time className="shrink-0 text-meta text-muted-foreground tabular" dateTime={c.last_activity_at ?? undefined}>
            {listTime(c.last_activity_at)}
          </time>
        </div>
        {c.company_name && c.contact_name ? (
          <span className="truncate text-meta text-muted-foreground" dir="auto">
            {c.contact_name}
          </span>
        ) : null}
        <div className="flex items-center gap-1.5">
          {out ? <MessageTicks status={last?.status} /> : null}
          <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground" dir="auto">
            {out ? ti.you : ""}
            {last?.body || (last ? ti.media : "")}
          </span>
          {c.unread_count > 0 ? (
            <span
              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-meta font-semibold text-primary-foreground tabular"
              aria-label={ti.unreadCount(c.unread_count)}
            >
              {formatNumber(c.unread_count)}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {attention ? <NeedsAttentionBadge /> : null}
          <ConversationStateChip state={c.state} />
          {c.intent !== SUSPECTED ? <IntentChip intent={c.intent} /> : null}
        </div>
      </Link>
    </li>
  );
}

/** Conversation list pane: search, filters, unknown-number lane, rows, infinite scroll (DESIGN.md 4.2). */
export function ConversationList({ query, items, filters, search, onSearch, onFilters, selectedId, cursorId, linkSearch, className }: ConversationListProps) {
  const unknown = useUnknownCount();
  const sentinel = useRef<HTMLDivElement>(null);
  const showSkeleton = useDelayedFlag(query.isPending);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const filtered = Boolean(filters.q || filters.state || filters.intent || filters.account_id || filters.assigned_user_id || filters.unread || filters.unknown || filters.company_id);
  const unknownCount = unknown.data ?? 0;

  return (
    <section aria-label={ti.listLabel} className={cn("flex min-h-0 flex-col bg-card", className)} data-testid="conversation-list">
      <div className="flex flex-col gap-2 border-b p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={ti.search}
            aria-label={ti.search}
            className="ps-8"
            data-page-search
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterPopover filters={filters} onFilters={onFilters} />
          <Toggle size="sm" variant="outline" pressed={Boolean(filters.unread)} onPressedChange={(p) => onFilters({ unread: p || undefined })}>
            {ti.unread}
          </Toggle>
          <Toggle
            size="sm"
            variant="outline"
            pressed={filters.intent === SUSPECTED}
            onPressedChange={(p) => onFilters({ intent: p ? SUSPECTED : undefined })}
            title={ti.needsAttentionHint}
            data-testid="filter-attention"
            className="data-[state=on]:border-bad/50 data-[state=on]:bg-bad-soft data-[state=on]:text-bad"
          >
            <MessageCircleWarning aria-hidden />
            {ti.needsAttention}
          </Toggle>
          <Toggle
            size="sm"
            variant="outline"
            pressed={Boolean(filters.unknown)}
            onPressedChange={(p) => onFilters({ unknown: p || undefined })}
            data-testid="filter-unknown"
          >
            {ti.unknown}
          </Toggle>
          {filters.company_id ? (
            <Button size="sm" variant="secondary" onClick={() => onFilters({ company_id: undefined })} aria-label={ti.clearFilters}>
              {ti.companyFilter(items[0]?.company_name ?? filters.company_id)}
              <X aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      {!filters.unknown && unknownCount > 0 ? (
        <button
          type="button"
          onClick={() => onFilters({ unknown: true })}
          className="flex items-center gap-2 border-b bg-warn-soft px-3 py-2 text-start text-sm hover:bg-warn-soft/70"
          data-testid="unknown-lane"
          title={ti.unknownLaneHint}
        >
          <UserRoundSearch className="size-4 shrink-0 text-warn" aria-hidden />
          <span className="font-medium">{ti.unknownLane(unknownCount)}</span>
        </button>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {query.isPending ? (
          showSkeleton ? (
            <ul aria-busy className="flex flex-col">
              {Array.from({ length: 6 }, (_, i) => (
                <li key={i} className="flex flex-col gap-2 border-b px-3 py-3">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                </li>
              ))}
            </ul>
          ) : null
        ) : query.isError ? (
          <div className="p-3">
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState compact icon={MessageSquareDashed} title={filtered ? ti.empty : ti.emptyAll} description={filtered ? undefined : ti.emptyHint} className="m-3" />
        ) : (
          <ul aria-label={ti.listLabel}>
            {items.map((c) => (
              <Row key={c.id} c={c} selected={c.id === selectedId} cursor={c.id === cursorId} to={`/inbox/${c.id}${linkSearch}`} />
            ))}
          </ul>
        )}
        <div ref={sentinel} aria-hidden className="h-4" />
        {isFetchingNextPage ? <p className="px-3 py-2 text-center text-meta text-muted-foreground">{ti.loadingMore}</p> : null}
      </div>
    </section>
  );
}
