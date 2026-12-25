import { Ban, FileText, Loader2, MessageSquareQuote, Paperclip, SendHorizontal, SpellCheck, Sparkles, X } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { toast } from "sonner";

import { Kbd } from "@/components/Kbd";
import { useCurrentUser } from "@/features/auth/api";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAcceptSuggestion, usePreviewTemplate, useSendMessage, useUploadAttachment } from "@/features/inbox/api";
import { ti } from "@/features/inbox/i18n";
import { hasCode, useProofread, useTemplateOptions } from "@/features/shared-wa/api";
import { AiUnavailable } from "@/features/shared-wa/components/AiCard";
import { ProofreadPanel } from "@/features/shared-wa/components/ProofreadPanel";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Attachment, Conversation, Message, ProofreadOutput, WaAccount } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

export interface Draft {
  text: string;
  /** The AI reply suggestion the text came from (accepted with `final_text` when sent). */
  suggestionId?: string | null;
}

interface ComposerProps {
  conversation: Conversation;
  account: WaAccount | null;
  draft: Draft;
  onDraft: (d: Draft) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onEscape?: () => void;
  onSent?: () => void;
  /** The optimistic outbound bubble while a send is in flight (null when it ends). */
  onPending?: (message: Message | null) => void;
}

/** Optimistic bubble shown in the thread while POST /messages is pending (status "sending" → spinner tick). */
function pendingBubble(conversationId: string, text: string, attachment: Attachment | null, userId: string | null): Message {
  return {
    id: `pending-${Date.now()}`,
    conversation_id: conversationId,
    direction: "outbound",
    body: text || attachment?.file_name || null,
    status: "sending",
    occurred_at: new Date().toISOString(),
    status_at: null,
    error: null,
    campaign_id: null,
    sent_by_user_id: userId,
    sequence_step_id: null,
    template_id: null,
    template_variant_id: null,
    media_kind: attachment ? ((attachment.mime ?? "").startsWith("image/") ? "image" : "document") : null,
    media_mime: attachment?.mime ?? null,
    media_path: null,
    unknown_delivery: false,
    wa_message_id: null,
  };
}

const MAX_ROWS = 8;

function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  const line = parseFloat(getComputedStyle(el).lineHeight) || 24;
  el.style.height = `${Math.min(el.scrollHeight, line * MAX_ROWS + 16)}px`;
}

function QuickReplies({ conversation, onInsert }: { conversation: Conversation; onInsert: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const templates = useTemplateOptions("quick,reply");
  const preview = usePreviewTemplate();
  const pick = (id: string, body: string) => {
    setOpen(false);
    if (!conversation.company_id) {
      toast.warning(ti.quickNoCompany);
      onInsert(body);
      return;
    }
    preview.mutate(
      { templateId: id, body: { company_id: conversation.company_id, contact_id: conversation.contact_id } },
      {
        onSuccess: (r) => {
          if (r.text) onInsert(r.text);
          else toast.error(ti.quickMissing(r.missing_variables.join("، ")));
        },
      },
    );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={ti.quickReplies} disabled={preview.isPending} data-testid="quick-replies">
              {preview.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <MessageSquareQuote aria-hidden />}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{ti.quickReplies}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" side="top" className="w-80 p-0">
        <Command>
          <CommandInput placeholder={ti.quickSearch} aria-label={ti.quickSearch} />
          <CommandList>
            <CommandEmpty>{ti.quickEmpty}</CommandEmpty>
            <CommandGroup>
              {(templates.data ?? []).map((t) => (
                <CommandItem key={t.id} value={`${t.name} ${t.body}`} onSelect={() => pick(t.id, t.body)}>
                  <FileText aria-hidden />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{t.name}</span>
                    <span className="truncate text-meta text-muted-foreground" dir="auto">
                      {labelOf(wa.purpose, t.purpose)} · {t.body}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Composer (DESIGN.md 5): auto-growing textarea, quick replies, proofread diff, attachment, Ctrl+Enter sends. */
export function Composer({ conversation, account, draft, onDraft, textareaRef, onEscape, onSent, onPending }: ComposerProps) {
  const me = useCurrentUser();
  const send = useSendMessage(conversation.id);
  const accept = useAcceptSuggestion(conversation.id);
  const proofread = useProofread();
  const upload = useUploadAttachment();
  const fileInput = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [proof, setProof] = useState<{ original: string; output: ProofreadOutput; latency: number | null } | null>(null);
  const [optedOut, setOptedOut] = useState(false);

  const blocked = optedOut || conversation.state === "opted_out";
  const accountDown = account !== null && account.status !== "connected";
  const entity = conversation.company_id
    ? { type: "company" as const, id: conversation.company_id }
    : conversation.contact_id
      ? { type: "contact" as const, id: conversation.contact_id }
      : null;
  const canSend = !blocked && !accountDown && !send.isPending && (draft.text.trim().length > 0 || attachment !== null);

  const setText = (text: string) => {
    onDraft({ ...draft, text });
    requestAnimationFrame(() => autoGrow(textareaRef.current));
  };

  const insert = (text: string) => {
    const el = textareaRef.current;
    if (!el) return setText(draft.text ? `${draft.text}\n${text}` : text);
    const start = el.selectionStart ?? draft.text.length;
    const end = el.selectionEnd ?? draft.text.length;
    const next = draft.text.slice(0, start) + text + draft.text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const doSend = () => {
    if (!canSend) return;
    const text = draft.text.trim();
    const suggestionId = draft.suggestionId;
    const sentAttachment = attachment;
    // The API may wait ~20 s (humanised gap) plus the typing delay: show the bubble at once and free the box.
    onPending?.(pendingBubble(conversation.id, text, sentAttachment, me?.id ?? null));
    onDraft({ text: "" });
    setAttachment(null);
    setProof(null);
    requestAnimationFrame(() => autoGrow(textareaRef.current));
    send.mutate(
      { text: text || null, attachment_id: sentAttachment?.id ?? null },
      {
        onSuccess: (res) => {
          for (const w of res.warnings ?? []) toast.warning(w, { duration: 8000 });
          if (suggestionId) accept.mutate({ id: suggestionId, body: { final_text: text } });
          onSent?.();
        },
        onError: (err) => {
          // Give the text back (unless the operator already typed something new).
          const el = textareaRef.current;
          if (!el || !el.value.trim()) onDraft({ text, suggestionId });
          if (sentAttachment) setAttachment((a) => a ?? sentAttachment);
          if (hasCode(err, "opted_out")) setOptedOut(true);
          else toast.error(errorMessage(err), { description: ti.sendFailedRestored });
        },
        onSettled: () => onPending?.(null),
      },
    );
  };

  const runProofread = () => {
    const text = draft.text.trim();
    if (!text) return;
    proofread.mutate(
      { text, purpose: "reply", conversation_id: conversation.id, company_id: conversation.company_id },
      { onSuccess: (r) => setProof({ original: text, output: r.output, latency: r.job.latency_ms }) },
    );
  };

  const onFile = (file: File | undefined) => {
    if (!file || !entity) return;
    upload.mutate({ file, entityType: entity.type, entityId: entity.id }, { onSuccess: (a) => setAttachment(a) });
  };

  return (
    <div className="flex flex-col gap-2 border-t bg-card p-3" data-testid="composer">
      {blocked ? (
        <p role="alert" className="flex items-center gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm" data-testid="opted-out-notice">
          <Ban className="size-4 shrink-0 text-bad" aria-hidden />
          {ti.optedOut}
        </p>
      ) : accountDown && account ? (
        <p role="status" className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-sm">
          {ti.accountDown(account.label)}
        </p>
      ) : null}
      {proof ? (
        <ProofreadPanel
          original={proof.original}
          output={proof.output}
          latencyMs={proof.latency}
          onAccept={(text) => {
            setText(text);
            setProof(null);
          }}
          onDismiss={() => setProof(null)}
        />
      ) : null}
      {proofread.isError ? <AiUnavailable error={proofread.error} onRetry={runProofread} /> : null}
      {send.isPending ? (
        <p role="status" className="flex items-center gap-2 text-meta text-muted-foreground" data-testid="composer-pending">
          <Loader2 className="size-3.5 animate-spin text-warn motion-reduce:animate-none" aria-hidden />
          {ti.sendingSlow}
        </p>
      ) : null}
      {draft.suggestionId ? (
        <p className="flex items-center gap-2 text-meta text-brand">
          <Sparkles className="size-3.5" aria-hidden />
          {ti.usingSuggestion}
          <button type="button" className="underline-offset-2 hover:underline" onClick={() => onDraft({ ...draft, suggestionId: null })}>
            {ti.clearSuggestion}
          </button>
        </p>
      ) : null}
      {attachment || upload.isPending ? (
        <div className="flex items-center gap-2 self-start rounded-md border bg-surface-2 px-2 py-1 text-meta">
          <Paperclip className="size-3.5" aria-hidden />
          <span dir="auto">{upload.isPending ? ti.uploading : attachment?.file_name}</span>
          {attachment ? (
            <button type="button" aria-label={ti.removeAttachment} onClick={() => setAttachment(null)}>
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        dir="auto"
        rows={2}
        value={draft.text}
        disabled={blocked}
        aria-label={ti.composerLabel}
        placeholder={ti.composer}
        onChange={(e) => {
          onDraft({ ...draft, text: e.target.value });
          autoGrow(e.target);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            doSend();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
            onEscape?.();
          }
        }}
        className={cn(
          "min-h-16 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-body leading-relaxed outline-none placeholder:text-muted-foreground",
          "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50",
        )}
        data-testid="composer-input"
      />
      <div className="flex flex-wrap items-center gap-1">
        <QuickReplies conversation={conversation} onInsert={insert} />
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={entity ? ti.attach : ti.attachNeedsCompany}
                disabled={!entity || blocked || upload.isPending}
                onClick={() => fileInput.current?.click()}
              >
                <Paperclip aria-hidden />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{entity ? ti.attach : ti.attachNeedsCompany}</TooltipContent>
        </Tooltip>
        <input ref={fileInput} type="file" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} data-testid="composer-file" />
        <Button type="button" variant="ghost" size="sm" onClick={runProofread} disabled={!draft.text.trim() || proofread.isPending || blocked} data-testid="proofread">
          {proofread.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <SpellCheck aria-hidden />}
          {proofread.isPending ? wa.proofread.running : wa.proofread.button}
        </Button>
        <span className="ms-auto hidden text-meta text-muted-foreground lg:inline">
          <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> {ti.send}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="ms-auto lg:ms-2">
              <Button type="button" onClick={doSend} disabled={!canSend} data-testid="send">
                {send.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <SendHorizontal className="rtl:rotate-180" aria-hidden />}
                {send.isPending ? ti.sending : ti.send}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{accountDown && account ? ti.accountDown(account.label) : ti.sendHint}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
