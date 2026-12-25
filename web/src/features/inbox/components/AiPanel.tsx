import { BookOpenCheck, Check, CircleHelp, Loader2, Pencil, ScanSearch, ScrollText, Send, UserPlus, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useAcceptSuggestion, useConversationJob, useObjection, useRejectSuggestion, useSuggestions } from "@/features/inbox/api";
import { ti } from "@/features/inbox/i18n";
import { currentSuggestions, payloadOf, type ContactPayload, type ReplyPayload, type UpdatePayload } from "@/features/inbox/utils";
import { AiCard, AiGateNotice, AiUnavailable, FlagChips } from "@/features/shared-wa/components/AiCard";
import { IntentChip } from "@/features/shared-wa/components/chips";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { AiResult, ApplyIn, Conversation, Suggestion } from "@/features/shared-wa/types";
import { useAiGate } from "@/features/shared-wa/useAiGate";
import { cn } from "@/lib/utils";

interface AiPanelProps {
  conversation: Conversation;
  /** The company's current lifecycle stage (for the "from → to" line of a stage update). */
  currentStage?: string | null;
  /** Put a text in the composer (with the reply suggestion it came from). */
  onUseText: (text: string, suggestionId?: string | null) => void;
}

function RejectButton({ suggestion, conversationId, label = ti.rejectReply }: { suggestion: Suggestion; conversationId: string; label?: string }) {
  const reject = useRejectSuggestion(conversationId);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`${label}: ${(suggestion.payload as ReplyPayload).label ?? ""}`.trim()}>
          <X aria-hidden />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-64 flex-col gap-2">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={wa.ai.rejectReason} aria-label={wa.ai.rejectReason} dir="auto" />
        <Button
          size="sm"
          variant="destructive"
          disabled={reject.isPending}
          onClick={() =>
            reject.mutate(
              { id: suggestion.id, reason: reason.trim() },
              {
                onSuccess: () => {
                  setOpen(false);
                  toast(wa.ai.rejected);
                },
              },
            )
          }
        >
          {ti.rejectConfirm}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function ReplyCard({ s, conversationId, onUseText, index }: { s: Suggestion; conversationId: string; onUseText: AiPanelProps["onUseText"]; index: number }) {
  const p = payloadOf<ReplyPayload>(s);
  // Offer policy (aiPolicy.ts): a soft flag keeps «استخدام» disabled until the text is edited.
  const gate = useAiGate(p.text ?? "", p.flags);
  return (
    <AiCard
      title={p.label || ti.replies}
      meta={<span className="tabular">{index + 1}</span>}
      testId={`ai-reply-${s.id}`}
      actions={
        gate.editing ? (
          <>
            <Button size="sm" onClick={() => onUseText(gate.text, s.id)} disabled={!gate.canUseEdited}>
              <Check aria-hidden />
              {ti.useEdited}
            </Button>
            <Button size="sm" variant="ghost" onClick={gate.cancelEdit}>
              {wa.proofread.dismiss}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" onClick={() => onUseText(p.text ?? "", s.id)} disabled={!gate.canUseOriginal} data-testid="ai-use">
              <Send className="rtl:rotate-180" aria-hidden />
              {ti.useReply}
            </Button>
            {!gate.blocked ? (
              <Button size="sm" variant="outline" onClick={gate.startEdit}>
                <Pencil aria-hidden />
                {ti.editReply}
              </Button>
            ) : null}
            <RejectButton suggestion={s} conversationId={conversationId} />
          </>
        )
      }
    >
      {gate.editing ? (
        <textarea
          value={gate.text}
          onChange={(e) => gate.setText(e.target.value)}
          dir="auto"
          rows={4}
          aria-label={ti.editReply}
          className="w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : (
        <p dir="auto" className="leading-relaxed whitespace-pre-wrap">
          {p.text}
        </p>
      )}
      <FlagChips flags={p.flags} className="mt-1" />
      <AiGateNotice gate={gate} className="mt-1.5" />
    </AiCard>
  );
}

function ContactCard({ s, conversationId }: { s: Suggestion; conversationId: string }) {
  const accept = useAcceptSuggestion(conversationId);
  const p = payloadOf<ContactPayload>(s);
  const c = p.new_contact ?? {};
  const existing = p.existing ?? [];
  return (
    <AiCard
      title={ti.contactCard}
      testId={`ai-contact-${s.id}`}
      actions={
        <>
          <Button
            size="sm"
            disabled={accept.isPending}
            onClick={() =>
              accept.mutate(
                { id: s.id, body: { apply: { new_contact: true } } },
                { onSuccess: (r) => toast.success(r.messages_ar.join("، ") || wa.ai.accepted) },
              )
            }
          >
            <UserPlus aria-hidden />
            {ti.addContact}
          </Button>
          <RejectButton suggestion={s} conversationId={conversationId} />
        </>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">{wa.picker.contact}</dt>
        <dd className="font-medium" dir="auto">
          {c.name || "—"}
        </dd>
        {c.role ? (
          <>
            <dt className="text-muted-foreground">{ti.role}</dt>
            <dd dir="auto">{c.role}</dd>
          </>
        ) : null}
        {c.phone ? (
          <>
            <dt className="text-muted-foreground">{ti.mobile}</dt>
            <dd>
              <Ltr className="tabular">{c.phone}</Ltr>
            </dd>
          </>
        ) : null}
        {c.email ? (
          <>
            <dt className="text-muted-foreground">{ti.email}</dt>
            <dd>
              <Ltr>{c.email}</Ltr>
            </dd>
          </>
        ) : null}
      </dl>
      {existing.length ? <StatusChip tone="warn" label={`${ti.contactExisting}: ${existing.map((e) => e.full_name).filter(Boolean).join("، ")}`} className="mt-2" /> : null}
    </AiCard>
  );
}

type UpdateKey = keyof ApplyIn;

function UpdateCard({ s, conversationId, currentStage }: { s: Suggestion; conversationId: string; currentStage?: string | null }) {
  const accept = useAcceptSuggestion(conversationId);
  const p = payloadOf<UpdatePayload>(s);
  const items: { key: UpdateKey; label: string; danger?: boolean }[] = [];
  if (p.lifecycle_stage) {
    const to = labelOf(wa.lifecycle, p.lifecycle_stage);
    items.push({ key: "lifecycle_stage", label: currentStage ? ti.updateStage(labelOf(wa.lifecycle, currentStage), to) : ti.updateStageTo(to) });
  }
  if (p.next_followup_days) items.push({ key: "next_followup_days", label: ti.updateFollowup(p.next_followup_days) });
  if (p.tasks?.length) items.push({ key: "tasks", label: p.tasks.map((t) => ti.updateTask(t.title, t.due_in_days ?? 1)).join(" · ") });
  if (p.new_contact?.name) items.push({ key: "new_contact", label: ti.updateNewContact(p.new_contact.name) });
  if (p.opt_out) items.push({ key: "opt_out", label: ti.updateOptOut, danger: true });
  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((i) => [i.key, !i.danger])));
  const allChecked = items.every((i) => checked[i.key]);
  const anyChecked = items.some((i) => checked[i.key]);
  const submit = () => {
    const apply: ApplyIn = {};
    for (const i of items) (apply as Record<string, boolean>)[i.key] = Boolean(checked[i.key]);
    accept.mutate({ id: s.id, body: { apply } }, { onSuccess: (r) => toast.success(r.messages_ar.join("، ") || wa.ai.accepted) });
  };
  return (
    <AiCard
      title={ti.updateCard}
      testId={`ai-update-${s.id}`}
      actions={
        <>
          <Button size="sm" onClick={submit} disabled={!anyChecked || accept.isPending}>
            <Check aria-hidden />
            {allChecked ? ti.applyAll : ti.applySelected}
          </Button>
          <RejectButton suggestion={s} conversationId={conversationId} />
        </>
      }
    >
      {p.summary ? (
        <p className="mb-2 text-muted-foreground" dir="auto">
          {p.summary}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {items.map((i) => (
          <li key={i.key}>
            <label className={cn("flex items-start gap-2", i.danger && "text-bad")}>
              <Checkbox checked={Boolean(checked[i.key])} onCheckedChange={(v) => setChecked((c) => ({ ...c, [i.key]: v === true }))} className="mt-0.5" />
              <span dir="auto">{i.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </AiCard>
  );
}

function SummaryCard({ conversation }: { conversation: Conversation }) {
  const job = useConversationJob("/api/ai/thread-summary", conversation.id);
  const out = job.data?.output as { summary?: string; open_questions?: string[]; next_step?: string } | undefined;
  const stored = conversation.is_unknown ? null : conversation.ai_summary;
  const summary = out?.summary ?? stored;
  return (
    <AiCard
      title={ti.summary}
      testId="ai-summary"
      actions={
        <Button size="sm" variant="outline" onClick={() => job.mutate()} disabled={job.isPending}>
          {job.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <ScrollText aria-hidden />}
          {summary ? ti.resummarize : ti.summarize}
        </Button>
      }
    >
      {job.isError ? <AiUnavailable error={job.error} onRetry={() => job.mutate()} /> : null}
      {summary ? (
        <p dir="auto" className="leading-relaxed">
          {summary}
        </p>
      ) : (
        <p className="text-muted-foreground">{ti.noSummary}</p>
      )}
      {out?.open_questions?.length ? (
        <div className="mt-2">
          <p className="text-meta font-semibold text-muted-foreground">{ti.openQuestions}</p>
          <ul className="list-disc ps-5">
            {out.open_questions.map((q) => (
              <li key={q} dir="auto">
                {q}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {out?.next_step ? (
        <p className="mt-2">
          <span className="font-semibold">{ti.nextStep}: </span>
          <span dir="auto">{out.next_step}</span>
        </p>
      ) : null}
    </AiCard>
  );
}

/** «استخدام في الرد» for a memory answer, under the offer policy (flags of the objection_answer output). */
function AnswerUse({ answer, flags, onUseText }: { answer: string; flags?: string[]; onUseText: AiPanelProps["onUseText"] }) {
  const gate = useAiGate(answer, flags);
  return (
    <div className="flex flex-col gap-1.5">
      {gate.editing ? (
        <textarea
          value={gate.text}
          onChange={(e) => gate.setText(e.target.value)}
          dir="auto"
          rows={4}
          aria-label={ti.editReply}
          className="w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : null}
      <FlagChips flags={flags} />
      <AiGateNotice gate={gate} />
      <div className="flex flex-wrap gap-2">
        {gate.editing ? (
          <>
            <Button size="sm" onClick={() => onUseText(gate.text)} disabled={!gate.canUseEdited}>
              <Check aria-hidden />
              {ti.useEdited}
            </Button>
            <Button size="sm" variant="ghost" onClick={gate.cancelEdit}>
              {wa.proofread.dismiss}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => onUseText(answer)} disabled={!gate.canUseOriginal}>
              {ti.useAnswer}
            </Button>
            {gate.gated && !gate.blocked ? (
              <Button size="sm" variant="outline" onClick={gate.startEdit}>
                <Pencil aria-hidden />
                {ti.editReply}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function AskMemory({ conversation, onUseText }: AiPanelProps) {
  const [question, setQuestion] = useState("");
  const ask = useObjection();
  const out = ask.data?.output as { answer?: string; cited_facts?: { text: string; supported?: boolean }[]; needs_team?: boolean; flags?: string[] } | undefined;
  const submit = () => {
    if (question.trim()) ask.mutate({ question: question.trim(), conversation_id: conversation.id, company_id: conversation.company_id });
  };
  return (
    <AiCard title={ti.ask} testId="ai-ask">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={ti.askPlaceholder} aria-label={ti.ask} dir="auto" className="bg-card" />
        <Button type="submit" size="sm" className="h-9" disabled={!question.trim() || ask.isPending}>
          {ask.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <CircleHelp aria-hidden />}
          {ask.isPending ? ti.asking : ti.askButton}
        </Button>
      </form>
      {ask.isError ? <AiUnavailable error={ask.error} onRetry={submit} className="mt-2" /> : null}
      {out?.answer ? (
        <div className="mt-2 flex flex-col gap-2" data-testid="ask-answer">
          <p dir="auto" className="leading-relaxed">
            {out.answer}
          </p>
          {out.needs_team ? <StatusChip tone="warn" label={wa.ai.needsTeam} /> : null}
          {out.cited_facts?.length ? (
            <div>
              <p className="text-meta font-semibold text-muted-foreground">{wa.ai.citedFacts}</p>
              <ul className="mt-1 flex flex-wrap gap-1">
                {out.cited_facts.map((f) => (
                  <li
                    key={f.text}
                    className={cn("inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-meta", f.supported === false ? "bg-warn-soft text-warn" : "bg-surface-2 text-foreground")}
                    title={f.supported === false ? wa.ai.unsupported : undefined}
                    dir="auto"
                  >
                    {f.supported === false ? <CircleHelp className="size-3" aria-label={wa.ai.unsupported} /> : <BookOpenCheck className="size-3" aria-hidden />}
                    {f.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <AnswerUse key={ask.data?.job.id ?? out.answer} answer={out.answer} flags={out.flags} onUseText={onUseText} />
        </div>
      ) : null}
    </AiCard>
  );
}

/** AI cards for the open conversation: triage, suggested replies, contact and record updates, summary, memory. */
export function AiPanel({ conversation, currentStage, onUseText }: AiPanelProps) {
  const suggestions = useSuggestions(conversation.id);
  const triage = useConversationJob("/api/ai/triage", conversation.id);
  const items = suggestions.data?.items ?? [];
  const { replies, update: latestUpdate, contacts } = currentSuggestions(items);
  const updates = latestUpdate ? [latestUpdate] : [];
  const triageOut = triage.data?.output as { intent?: string; interest_score?: number; summary?: string } | undefined;
  const up = latestUpdate ? payloadOf<UpdatePayload>(latestUpdate) : null;
  const intent = triageOut?.intent ?? conversation.intent ?? up?.intent;
  // interest_score: this run's triage, else the newest update card, else the newest triage's reply cards.
  const replyScore = replies.map((s) => payloadOf<ReplyPayload>(s).interest_score).find((n) => typeof n === "number");
  const score = triageOut?.interest_score ?? up?.interest_score ?? replyScore;
  const summary = triageOut?.summary ?? up?.summary;

  const run = () =>
    triage.mutate(undefined, {
      onSuccess: (r: AiResult) => toast.success(`${ti.analyzed}${r.job.latency_ms ? ` · ${wa.common.latency(r.job.latency_ms)}` : ""}`),
    });

  return (
    <section aria-label={ti.aiTitle} className="flex flex-col gap-3" data-testid="ai-panel">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{ti.aiTitle}</h3>
        <Button size="sm" variant="outline" onClick={run} disabled={triage.isPending} data-testid="analyze-now">
          {triage.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <ScanSearch aria-hidden />}
          {triage.isPending ? ti.analyzing : ti.analyzeNow}
        </Button>
      </div>
      {triage.isError ? <AiUnavailable error={triage.error} onRetry={run} /> : null}

      {intent || summary ? (
        <AiCard title={ti.triage} meta={score !== undefined ? <span className="tabular">{ti.interest(score)}</span> : undefined} testId="ai-triage">
          <div className="flex flex-col gap-1.5">
            <IntentChip intent={intent} className="self-start" />
            {score !== undefined ? (
              <div className="h-1.5 overflow-hidden rounded-full bg-card" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score} aria-label={ti.interest(score)}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
              </div>
            ) : null}
            {summary ? <p dir="auto">{summary}</p> : null}
          </div>
        </AiCard>
      ) : null}

      {suggestions.isPending ? (
        <Skeleton className="h-24 w-full rounded-xl" />
      ) : suggestions.isError ? (
        <AiUnavailable error={suggestions.error} onRetry={() => void suggestions.refetch()} />
      ) : items.length === 0 ? (
        <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">{ti.noSuggestions}</p>
      ) : null}

      {replies.length ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-meta font-semibold text-muted-foreground">{ti.replies}</h4>
          {replies.map((s, i) => (
            <ReplyCard key={s.id} s={s} index={i} conversationId={conversation.id} onUseText={onUseText} />
          ))}
        </div>
      ) : null}
      {contacts.map((s) => (
        <ContactCard key={s.id} s={s} conversationId={conversation.id} />
      ))}
      {updates.map((s) => (
        <UpdateCard key={s.id} s={s} conversationId={conversation.id} currentStage={currentStage} />
      ))}
      <SummaryCard conversation={conversation} />
      <AskMemory conversation={conversation} onUseText={onUseText} />
    </section>
  );
}
