import { useQueryClient } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { Kbd } from "@/components/Kbd";
import { PageHeader } from "@/components/PageHeader";
import { inboxKeys, patchListConversation, patchThreadMessage, useConversations, useSuggestions, useThread, type InboxFilters } from "@/features/inbox/api";
import type { Draft } from "@/features/inbox/components/Composer";
import { ConversationList } from "@/features/inbox/components/ConversationList";
import { SidePanel } from "@/features/inbox/components/SidePanel";
import { Thread } from "@/features/inbox/components/Thread";
import { ti } from "@/features/inbox/i18n";
import { conversationTitle, currentSuggestions, inboxPanes, payloadOf, type ReplyPayload } from "@/features/inbox/utils";
import { Drawer } from "@/features/shared-wa/components/Drawer";
import type { AiSuggestionEvent, InboxMessageEvent, InboxStatusEvent } from "@/features/shared-wa/live";
import type { Message } from "@/features/shared-wa/types";
import { useDebouncedValue, useElementWidth, useMediaQuery } from "@/lib/hooks";
import { useLiveEvents } from "@/lib/live/hooks";
import { useShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

const FILTER_KEYS = ["state", "account_id", "intent", "assigned_user_id", "company_id"] as const;

function readFilters(sp: URLSearchParams): InboxFilters {
  const f: InboxFilters = {};
  for (const k of FILTER_KEYS) {
    const v = sp.get(k);
    if (v) f[k] = v;
  }
  if (sp.get("unread") === "1") f.unread = true;
  if (sp.get("unknown") === "1") f.unknown = true;
  return f;
}

/** صندوق الوارد: list | thread | side panel (DESIGN.md 4.2), keyboard J/K/Enter/R/1-3/Esc, live updates. */
export default function InboxPage() {
  const { id: selectedId } = useParams();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The panes follow the inbox's own width (measured before the first paint; the viewport only until then).
  const [panesRef, panesWidth] = useElementWidth<HTMLDivElement>();
  const viewportMd = useMediaQuery("(min-width: 768px)");
  const panes = inboxPanes(panesWidth);
  const isSplit = panesWidth > 0 ? panes.split : viewportMd;
  const isWide = panesWidth > 0 && panes.wide;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const [search, setSearch] = useState(() => sp.get("q") ?? "");
  const debounced = useDebouncedValue(search.trim(), 300);
  const filters: InboxFilters = { ...readFilters(sp), q: debounced || undefined };
  const linkSearch = sp.toString() ? `?${sp.toString()}` : "";

  const query = useConversations(filters);
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const thread = useThread(selectedId);
  const suggestions = useSuggestions(selectedId);
  const cursorId = cursor && items.some((c) => c.id === cursor) ? cursor : selectedId;
  const conversation = thread.data?.pages[0]?.conversation ?? items.find((c) => c.id === selectedId) ?? null;

  const setFilters = (patch: Partial<InboxFilters>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === false || v === "") next.delete(k);
      else next.set(k, v === true ? "1" : String(v));
    }
    setSp(next, { replace: true });
  };

  const onSearch = (q: string) => {
    setSearch(q);
    const next = new URLSearchParams(sp);
    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");
    setSp(next, { replace: true });
  };

  const open = (id: string) => void navigate(`/inbox/${id}${linkSearch}`);
  const draft = (selectedId && drafts[selectedId]) || { text: "" };
  const setDraft = (d: Draft) => {
    if (selectedId) setDrafts((all) => ({ ...all, [selectedId]: d }));
  };
  const focusComposer = () => requestAnimationFrame(() => composerRef.current?.focus());
  const putText = (text: string, suggestionId?: string | null) => {
    setDraft({ text, suggestionId: suggestionId ?? null });
    setDetailsOpen(false);
    focusComposer();
  };

  // --- keyboard (DESIGN.md 7) ---
  const move = (delta: number) => {
    if (!items.length) return;
    const idx = items.findIndex((c) => c.id === cursorId);
    const next = items[Math.max(0, Math.min(items.length - 1, idx < 0 ? 0 : idx + delta))];
    if (next) {
      setCursor(next.id);
      document.querySelector(`[data-testid="conv-${next.id}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  useShortcut("KeyJ", () => move(1));
  useShortcut("KeyK", () => move(-1));
  useShortcut("Enter", () => {
    if (cursorId) open(cursorId);
  });
  useShortcut("KeyR", focusComposer, { enabled: Boolean(selectedId) });
  useShortcut("Escape", () => void navigate(`/inbox${linkSearch}`), { enabled: Boolean(selectedId) && !isSplit });
  const { replies } = currentSuggestions(suggestions.data?.items ?? []);
  const pickReply = (n: number) => {
    const s = replies[n];
    if (s) putText(payloadOf<ReplyPayload>(s).text ?? "", s.id);
  };
  useShortcut("Digit1", () => pickReply(0), { enabled: Boolean(selectedId) });
  useShortcut("Digit2", () => pickReply(1), { enabled: Boolean(selectedId) });
  useShortcut("Digit3", () => pickReply(2), { enabled: Boolean(selectedId) });

  // --- live events ---
  useLiveEvents<InboxMessageEvent>("inbox.message", (p) => {
    // A suspected opt-out shows its red badge at once (the list refetch follows).
    if (p?.conversation_id && (p.suspected_opt_out || p.needs_attention)) {
      patchListConversation(qc, p.conversation_id, { needs_attention: true, intent: "suspected_opt_out" });
    }
    void qc.invalidateQueries({ queryKey: inboxKeys.lists });
    void qc.invalidateQueries({ queryKey: inboxKeys.unknownCount });
    if (p?.conversation_id) void qc.invalidateQueries({ queryKey: inboxKeys.thread(p.conversation_id) });
    if (p?.direction === "inbound") {
      const c = items.find((x) => x.id === p.conversation_id);
      const name = c ? conversationTitle(c) : ti.unknownCard;
      setAnnouncement(p.suspected_opt_out ? ti.suspectedFrom(name) : ti.newMessageFrom(name));
    }
  });
  useLiveEvents<InboxStatusEvent>("inbox.status", (p) => {
    if (!p?.conversation_id || !p.message_id) return;
    if (p.status && p.status !== "read_by_operator") patchThreadMessage(qc, p.conversation_id, p.message_id, { status: p.status });
    void qc.invalidateQueries({ queryKey: inboxKeys.lists });
  });
  useLiveEvents<{ conversation_id: string; message_id: string; reactions: Message["reactions"] }>("inbox.reaction", (p) => {
    if (p?.conversation_id && p.message_id) patchThreadMessage(qc, p.conversation_id, p.message_id, { reactions: p.reactions });
  });
  useLiveEvents<{ conversation_id: string }>("inbox.conversation", (p) => {
    void qc.invalidateQueries({ queryKey: inboxKeys.lists });
    if (p?.conversation_id) void qc.invalidateQueries({ queryKey: inboxKeys.thread(p.conversation_id) });
  });
  useLiveEvents<AiSuggestionEvent>("ai.suggestion", (p) => {
    if (!p?.conversation_id) return;
    void qc.invalidateQueries({ queryKey: inboxKeys.suggestions(p.conversation_id) });
    void qc.invalidateQueries({ queryKey: inboxKeys.thread(p.conversation_id) });
    void qc.invalidateQueries({ queryKey: inboxKeys.lists });
  });
  useLiveEvents<{ conversation_id?: string | null }>("ai.suggestion.decided", (p) => {
    if (p?.conversation_id) void qc.invalidateQueries({ queryKey: inboxKeys.suggestions(p.conversation_id) });
  });
  useLiveEvents("contact.opted_out", () => {
    void qc.invalidateQueries({ queryKey: inboxKeys.all });
  });

  const showList = isSplit || !selectedId;
  const showThread = isSplit || Boolean(selectedId);

  return (
    <div className="flex h-[calc(100dvh-var(--topbar-height)-2rem)] min-h-[520px] flex-col md:h-[calc(100dvh-var(--topbar-height)-3rem)]">
      <PageHeader
        title={ti.title}
        description={ti.description}
        className="mb-3"
        actions={
          <span className="hidden items-center gap-1 text-meta text-muted-foreground lg:flex" aria-hidden dir="ltr">
            <Kbd>J</Kbd>/<Kbd>K</Kbd> · <Kbd>Enter</Kbd> · <Kbd>R</Kbd> · <Kbd>1</Kbd>–<Kbd>3</Kbd>
          </span>
        }
      />
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {/* Sibling keys are unique per pane ("thread:…", "details:…"): two siblings keyed by the same conversation id
          left the previous thread on screen at every switch (React cannot tell which one to remove). */}
      <div ref={panesRef} className="flex min-h-0 flex-1 overflow-hidden rounded-xl border bg-card" data-testid="inbox-panes">
        {showList ? (
          <ConversationList
            key="list"
            query={query}
            items={items}
            filters={filters}
            search={search}
            onSearch={onSearch}
            onFilters={setFilters}
            selectedId={selectedId}
            cursorId={cursorId}
            linkSearch={linkSearch}
            className={cn("shrink-0", !isSplit ? "w-full" : panes.list === 320 ? "w-80 border-e" : "w-72 border-e")}
          />
        ) : null}
        {showThread ? (
          selectedId ? (
            <Thread
              key={`thread:${selectedId}`}
              conversationId={selectedId}
              draft={draft}
              onDraft={setDraft}
              textareaRef={composerRef}
              onBack={isSplit ? undefined : () => void navigate(`/inbox${linkSearch}`)}
              onOpenDetails={isWide ? undefined : () => setDetailsOpen(true)}
              className="flex-1"
            />
          ) : (
            <div key="empty" className="flex flex-1 items-center justify-center bg-bg p-6">
              <EmptyState icon={MessagesSquare} title={ti.noSelection} description={ti.noSelectionHint} className="max-w-md border-0 bg-transparent" />
            </div>
          )
        ) : null}
        {selectedId && isWide && conversation ? (
          <SidePanel
            key={`details:${selectedId}`}
            conversation={conversation}
            onUseText={putText}
            className={cn("shrink-0 border-s", panes.side === 360 ? "w-[360px]" : "w-80")}
          />
        ) : null}
      </div>
      {selectedId && !isWide && conversation ? (
        <Drawer open={detailsOpen} onOpenChange={setDetailsOpen} title={ti.details} testId="details-drawer">
          <SidePanel key={`drawer:${selectedId}`} conversation={conversation} onUseText={putText} className="bg-transparent p-0" />
        </Drawer>
      ) : null}
    </div>
  );
}
