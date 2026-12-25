import { ArrowRight, ChevronsUp, Loader2, PanelLeft } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";

import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { NameOrPhone } from "@/components/PhoneText";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { threadMessages, useMarkRead, useSendMessage, useThread } from "@/features/inbox/api";
import { Composer, type Draft } from "@/features/inbox/components/Composer";
import { HoldBanner } from "@/features/inbox/components/HoldBanner";
import { MessageBubble } from "@/features/inbox/components/MessageBubble";
import { ti } from "@/features/inbox/i18n";
import { conversationTitle, dayLabel, riyadhDay } from "@/features/inbox/utils";
import { useWaAccounts } from "@/features/shared-wa/api";
import { ConversationStateChip, IntentChip } from "@/features/shared-wa/components/chips";
import type { Message } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface ThreadProps {
  conversationId: string;
  draft: Draft;
  onDraft: (d: Draft) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Narrow screens: back to the list. */
  onBack?: () => void;
  /** Below 1280 px the side panel is a drawer: open it. */
  onOpenDetails?: () => void;
  className?: string;
}

const NEAR_BOTTOM_PX = 80;

/** Thread pane: header, messages with day separators, older pages via `before`, "↓ الأحدث" pill, composer. */
export function Thread({ conversationId, draft, onDraft, textareaRef, onBack, onOpenDetails, className }: ThreadProps) {
  const thread = useThread(conversationId);
  const accounts = useWaAccounts();
  const markRead = useMarkRead();
  const retry = useSendMessage(conversationId);
  const showSkeleton = useDelayedFlag(thread.isPending);
  const detail = thread.data?.pages[0];
  const conversation = detail?.conversation;
  const hold = detail?.hold?.suspected_opt_out ? detail.hold : null;
  // The composer's optimistic bubble while a manual send is in flight (it can take ~20–30 s).
  const [pending, setPending] = useState<Message | null>(null);
  const loadedMessages = useMemo(() => threadMessages(thread.data), [thread.data]);
  const messages = useMemo(() => (pending ? [...loadedMessages, pending] : loadedMessages), [loadedMessages, pending]);
  const byWaId = useMemo(() => new Map(messages.filter((m) => m.wa_message_id).map((m) => [m.wa_message_id as string, m])), [messages]);
  const account = accounts.data?.find((a) => a.id === conversation?.wa_account_id) ?? null;

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [seenLastId, setSeenLastId] = useState<string | undefined>(undefined);
  const lastId = messages[messages.length - 1]?.id;
  const firstId = messages[0]?.id;
  const loaded = detail !== undefined;
  const showPill = !atBottom && lastId !== undefined && lastId !== seenLastId;

  // Mark read once per opened conversation (gateway read receipt + unread_count = 0).
  const marked = useRef(new Set<string>());
  useEffect(() => {
    if (conversation && conversation.unread_count > 0 && !marked.current.has(conversation.id)) {
      marked.current.add(conversation.id);
      markRead.mutate(conversation.id);
    }
  }, [conversation, markRead]);

  // New conversation: start at the bottom.
  useLayoutEffect(() => {
    atBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversationId, loaded]);

  // A newer message: follow it when the reader is at the bottom, otherwise the pill appears.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [lastId]);

  // Older messages prepended: keep the viewport where it was.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && restore.current) {
      el.scrollTop = el.scrollHeight - restore.current.height + restore.current.top;
      restore.current = null;
    }
  }, [firstId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setSeenLastId(lastId);
  };

  const loadOlder = () => {
    const el = scrollRef.current;
    if (el) restore.current = { height: el.scrollHeight, top: el.scrollTop };
    void thread.fetchNextPage();
  };

  const toBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const onRetry = (m: Message) =>
    retry.mutate({ text: m.body }, { onSuccess: () => toast.success(ti.sent), onError: (e) => toast.error(errorMessage(e)) });

  let body: ReactNode;
  if (thread.isPending) {
    body = showSkeleton ? (
      <div className="flex flex-col gap-3 p-4" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className={cn("h-14 w-2/3 rounded-xl", i % 2 ? "self-end" : "self-start")} />
        ))}
      </div>
    ) : null;
  } else if (thread.isError) {
    body = (
      <div className="p-4">
        <ErrorState title={ti.conversationLoadFailed} error={thread.error} onRetry={() => void thread.refetch()} />
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-2 px-4 py-3">
        {thread.hasNextPage ? (
          <Button variant="outline" size="sm" className="self-center" onClick={loadOlder} disabled={thread.isFetchingNextPage} data-testid="load-older">
            {thread.isFetchingNextPage ? <Loader2 className="animate-spin" aria-hidden /> : <ChevronsUp aria-hidden />}
            {ti.loadOlder}
          </Button>
        ) : null}
        {messages.map((m, i) => {
          const day = riyadhDay(m.occurred_at);
          const prev = messages[i - 1];
          const sep = !prev || riyadhDay(prev.occurred_at) !== day;
          return (
            <Fragment key={m.id}>
              {sep ? (
                <div className="my-2 flex justify-center" role="separator" aria-label={dayLabel(day)}>
                  <span className="rounded-full border bg-card px-3 py-0.5 text-meta text-muted-foreground" data-testid="day-separator">
                    {dayLabel(day)}
                  </span>
                </div>
              ) : null}
              <MessageBubble m={m} quoted={m.quoted_wa_message_id ? byWaId.get(m.quoted_wa_message_id) : null} onRetry={onRetry} retrying={retry.isPending} />
            </Fragment>
          );
        })}
      </div>
    );
  }

  return (
    <section aria-label={ti.threadLabel} className={cn("relative flex min-h-0 min-w-0 flex-col bg-bg", className)} data-testid="thread">
      <header className="flex min-h-14 items-center gap-2 border-b bg-card px-3 py-2">
        {onBack ? (
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label={ti.back}>
            <ArrowRight aria-hidden />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-title font-semibold" data-testid="thread-title">
            {conversation ? <NameOrPhone value={conversationTitle(conversation)} /> : " "}
          </h2>
          {conversation ? (
            <p className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
              {conversation.company_name && conversation.contact_name ? <span dir="auto">{conversation.contact_name}</span> : null}
              {conversation.phone ? <Ltr className="tabular">{conversation.phone}</Ltr> : null}
              {account ? <span>· {account.label}</span> : null}
            </p>
          ) : null}
        </div>
        {conversation ? (
          <div className="hidden items-center gap-1 sm:flex">
            <ConversationStateChip state={conversation.state} />
            <IntentChip intent={conversation.intent} />
          </div>
        ) : null}
        {onOpenDetails ? (
          <Button variant="outline" size="sm" onClick={onOpenDetails} aria-label={ti.details}>
            <PanelLeft aria-hidden />
            <span className="hidden sm:inline">{ti.details}</span>
          </Button>
        ) : null}
      </header>

      {hold && conversation && conversation.state !== "opted_out" ? <HoldBanner key={hold.message_id ?? "hold"} conversationId={conversationId} hold={hold} /> : null}

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto" data-testid="thread-scroll">
        {body}
      </div>

      {showPill ? (
        <Button size="sm" className="absolute bottom-40 start-1/2 z-10 -translate-x-1/2 rounded-full shadow-pop rtl:translate-x-1/2" onClick={toBottom} data-testid="newest-pill">
          {ti.newest}
        </Button>
      ) : null}

      {conversation ? (
        <Composer
          key={conversation.id}
          conversation={conversation}
          account={account}
          draft={draft}
          onDraft={onDraft}
          textareaRef={textareaRef}
          onEscape={onBack}
          onPending={(m) => {
            if (m) atBottomRef.current = true;
            setPending(m);
          }}
          onSent={() => {
            atBottomRef.current = true;
          }}
        />
      ) : null}
    </section>
  );
}
