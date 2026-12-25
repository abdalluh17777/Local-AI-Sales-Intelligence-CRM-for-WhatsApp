// «الذكاء الاصطناعي» on the company page: pending suggestions for this company (call notes from voice memos, e-mail
// drafts, summaries, record updates…) with accept / reject. Nothing applies itself (DESIGN.md 1). Texts follow the
// offer policy (shared-wa/aiPolicy.ts): a soft flag keeps «اعتماد» disabled until the text is edited.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Mail, Pencil, PhoneCall, Sparkles, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmailDialog } from "@/features/email/EmailDialog";
import { tv } from "@/features/voice/i18n";
import { emailRecipients } from "@/features/email/recipients";
import { invalidateCrm } from "@/features/shared-crm/api";
import type { CompanyDetail } from "@/features/shared-crm/types";
import { AiCard, AiGateNotice, AiUnavailable, FlagChips } from "@/features/shared-wa/components/AiCard";
import { Panel } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { DecisionOut, Suggestion, SuggestionList } from "@/features/shared-wa/types";
import { useAiGate } from "@/features/shared-wa/useAiGate";
import { api, errorMessage } from "@/lib/api/client";
import { formatRelative } from "@/lib/format";

const KIND_LABEL: Record<string, string> = {
  call_note: "ملاحظة مكالمة",
  email: "مسودة بريد",
  summary: "ملخص",
  update: "تحديث السجل",
  contact: "جهة اتصال مقترحة",
  opening: "رسالة افتتاحية",
  reply: "رد مقترح",
};
/** Customer-facing text kinds whose use the offer policy gates. */
const GATED_KINDS = new Set(["opening", "reply"]);

const t = {
  title: "الذكاء الاصطناعي",
  description: "اقتراحات معلقة لهذه الشركة؛ لا يُطبَّق شيء قبل اعتمادك.",
  empty: "لا توجد اقتراحات معلقة.",
  logCall: "تسجيل كنشاط",
  useEmail: "استخدام المسودة",
  accept: "اعتماد",
  acceptEdited: "اعتماد النص المعدّل",
  edit: "تعديل",
  cancel: "إلغاء",
  reject: "رفض",
  accepted: "اُعتمد الاقتراح",
  rejected: "رُفض الاقتراح",
  outcome: "النتيجة",
  nextAction: "الإجراء التالي",
  subject: "الموضوع",
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const keys = { company: (id: string) => ["ai", "suggestions", "company", id] as const };

function useCompanySuggestions(companyId: string) {
  return useQuery({
    queryKey: keys.company(companyId),
    queryFn: ({ signal }) => api.get<SuggestionList>("/api/ai/suggestions", { query: { company_id: companyId, status: "pending", limit: 50 }, signal }),
    staleTime: 15_000,
    meta: { silent: true },
  });
}

function useDecide(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, finalText }: { id: string; action: "accept" | "reject"; finalText?: string | null }) =>
      api.post<DecisionOut>(`/api/ai/suggestions/${encodeURIComponent(id)}/${action}`, action === "accept" ? (finalText ? { final_text: finalText } : {}) : { reason: null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.company(companyId) });
      invalidateCrm(qc, "activities", "tasks", "contacts", "companies");
    },
  });
}

function SuggestionCard({ s, company }: { s: Suggestion; company: CompanyDetail }) {
  const decide = useDecide(company.id);
  const [emailOpen, setEmailOpen] = useState(false);
  const p = rec(s.payload);
  const interaction = rec(p.interaction);
  const outcomeCode = str(interaction.outcome) ?? str(p.outcome);
  const outcome = outcomeCode ? (tv.outcomes[outcomeCode] ?? outcomeCode) : null;
  const nextAction = str(interaction.next_action) ?? str(p.next_action);
  const text = str(p.summary) ?? str(p.text) ?? str(p.body) ?? str(p.transcript);
  const subject = str(p.subject);
  const flags = strings(p.flags);
  const gated = GATED_KINDS.has(s.kind);
  const gate = useAiGate(str(p.text) ?? text ?? "", gated ? flags : []);
  const run = (action: "accept" | "reject", finalText?: string | null) =>
    decide.mutate({ id: s.id, action, finalText }, { onSuccess: () => toast.success(action === "accept" ? t.accepted : t.rejected), onError: (e) => toast.error(errorMessage(e)) });
  const Icon = s.kind === "email" ? Mail : s.kind === "call_note" ? PhoneCall : Sparkles;
  let primary: ReactNode;
  if (s.kind === "email")
    primary = (
      <Button size="sm" onClick={() => setEmailOpen(true)}>
        <Mail aria-hidden />
        {t.useEmail}
      </Button>
    );
  else if (gate.editing)
    primary = (
      <>
        <Button size="sm" onClick={() => run("accept", gate.text)} disabled={decide.isPending || !gate.canUseEdited} data-testid="company-ai-accept">
          <Check aria-hidden />
          {t.acceptEdited}
        </Button>
        <Button size="sm" variant="ghost" onClick={gate.cancelEdit}>
          {t.cancel}
        </Button>
      </>
    );
  else
    primary = (
      <>
        <Button size="sm" onClick={() => run("accept")} disabled={decide.isPending || (gated && !gate.canUseOriginal)} data-testid="company-ai-accept">
          <Check aria-hidden />
          {s.kind === "call_note" ? t.logCall : t.accept}
        </Button>
        {gated && gate.gated && !gate.blocked ? (
          <Button size="sm" variant="outline" onClick={gate.startEdit} data-testid="company-ai-edit">
            <Pencil aria-hidden />
            {t.edit}
          </Button>
        ) : null}
      </>
    );
  return (
    <AiCard
      title={
        <span className="inline-flex items-center gap-1.5">
          <Icon className="size-3.5 text-brand" aria-hidden />
          {KIND_LABEL[s.kind] ?? s.kind}
        </span>
      }
      meta={s.created_at ? formatRelative(s.created_at) : undefined}
      testId={`company-ai-${s.kind}`}
      actions={
        <>
          {primary}
          {!gate.editing ? (
            <Button size="sm" variant="ghost" onClick={() => run("reject")} disabled={decide.isPending} data-testid="company-ai-reject">
              <X aria-hidden />
              {t.reject}
            </Button>
          ) : null}
        </>
      }
    >
      {subject ? (
        <p className="font-medium" dir="auto">
          {t.subject}: {subject}
        </p>
      ) : null}
      {outcome ? (
        <p dir="auto">
          <span className="text-muted-foreground">{t.outcome}: </span>
          {outcome}
        </p>
      ) : null}
      {nextAction ? (
        <p dir="auto">
          <span className="text-muted-foreground">{t.nextAction}: </span>
          {nextAction}
        </p>
      ) : null}
      {gate.editing ? (
        <textarea
          value={gate.text}
          onChange={(e) => gate.setText(e.target.value)}
          dir="auto"
          rows={5}
          aria-label={t.edit}
          className="w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : text ? (
        <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground" dir="auto">
          {text}
        </p>
      ) : null}
      {gated || s.kind === "email" ? <FlagChips flags={flags} className="mt-1" /> : null}
      {gated ? <AiGateNotice gate={gate} className="mt-1.5" /> : null}
      {emailOpen ? (
        <EmailDialog
          open={emailOpen}
          onOpenChange={setEmailOpen}
          ctx={{
            companyId: company.id,
            contactId: s.contact_id,
            recipients: emailRecipients(company.contacts ?? [], company.general_email),
            initial: { subject: subject ?? "", body: str(p.body_text) ?? str(p.body) ?? str(p.text) ?? "", suggestionId: s.id, flags },
          }}
          onSent={(body) => run("accept", body)}
        />
      ) : null}
    </AiCard>
  );
}

/** Pending AI suggestions of a company (voice call notes, e-mail drafts, …), newest first. */
export function CompanyAiPanel({ company }: { company: CompanyDetail }) {
  const q = useCompanySuggestions(company.id);
  const items = [...(q.data?.items ?? [])].sort((a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0));
  return (
    <Panel title={t.title} description={t.description} testId="company-ai" bodyClassName="flex flex-col gap-2">
      {q.isPending ? (
        <Skeleton className="h-20 w-full rounded-xl" />
      ) : q.isError ? (
        <AiUnavailable error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        items.slice(0, 8).map((s) => <SuggestionCard key={s.id} s={s} company={company} />)
      )}
      <span className="sr-only">{wa.ai.badge}</span>
    </Panel>
  );
}
