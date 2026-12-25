import { CircleCheck, MessageCircleQuestion, TriangleAlert, Users } from "lucide-react";
import { useState } from "react";

import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAskMemory } from "@/features/memory/api";
import { tm } from "@/features/memory/i18n";
import { citedFacts } from "@/features/memory/model";
import { isUnavailable } from "@/features/shared-wa/api";
import { AiCard, AiUnavailable, FlagChips } from "@/features/shared-wa/components/AiCard";
import { CompanyPicker, type PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import { Field, Panel } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import { isApiError } from "@/lib/api/client";

const asText = (v: unknown) => (typeof v === "string" ? v : "");

/** «اسأل الذاكرة»: an objection_answer job over the memory (POST /api/memory/ask). */
export function AskPanel() {
  const ask = useAskMemory();
  const [question, setQuestion] = useState("");
  const [company, setCompany] = useState<PickedCompany | null>(null);

  const run = () => {
    if (!question.trim()) return;
    ask.mutate({ question: question.trim(), company_id: company?.id ?? null });
  };

  const out = ask.data?.output ?? {};
  const facts = citedFacts(out.cited_facts);
  const flags = [...new Set([...(ask.data?.flags ?? []), ...(Array.isArray(out.flags) ? out.flags.filter((f): f is string => typeof f === "string") : [])])];
  const latency = ask.data?.job.latency_ms;
  const aiDown = ask.isError && (isUnavailable(ask.error) || (isApiError(ask.error) && ask.error.status === 409));

  return (
    <Panel title={tm.askTitle} description={tm.askDescription} testId="memory-ask">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <Field label={tm.question} required>
          {(id) => (
            <Textarea
              id={id}
              dir="auto"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={tm.questionPlaceholder}
              className="min-h-20"
              data-testid="ask-question"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  run();
                }
              }}
            />
          )}
        </Field>
        <Field label={tm.askCompany}>{(id) => <CompanyPicker id={id} value={company} onChange={setCompany} />}</Field>
        <div>
          <Button type="submit" disabled={!question.trim() || ask.isPending} data-testid="ask-submit">
            <MessageCircleQuestion aria-hidden />
            {ask.isPending ? tm.asking : tm.ask}
          </Button>
        </div>
      </form>

      <div className="mt-4 flex flex-col gap-3" aria-live="polite">
        {ask.isError ? (
          aiDown ? (
            <AiUnavailable error={ask.error} onRetry={run} />
          ) : (
            <ErrorState error={ask.error} onRetry={run} />
          )
        ) : ask.data ? (
          <AiCard title={tm.answer} meta={typeof latency === "number" ? wa.common.latency(latency) : undefined} testId="ask-answer">
            <p className="leading-[1.7] whitespace-pre-wrap" dir="auto">
              {asText(out.answer) || wa.common.none}
            </p>
            <div className="mt-3 flex flex-col gap-1.5">
              <p className="text-meta font-semibold text-muted-foreground">{wa.ai.citedFacts}</p>
              {facts.length ? (
                <ul className="flex flex-col gap-1.5" data-testid="cited-facts">
                  {facts.map((f, i) => (
                    <li
                      key={i}
                      data-supported={f.supported === false ? "false" : "true"}
                      className="flex flex-wrap items-start gap-2 rounded-md bg-surface/70 p-2"
                    >
                      {f.supported === false ? (
                        <StatusChip tone="warn" icon={TriangleAlert} label={wa.ai.unsupported} />
                      ) : (
                        <StatusChip tone="ok" icon={CircleCheck} label={tm.supported} />
                      )}
                      <span className="min-w-0 flex-1" dir="auto">
                        {f.text}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted-foreground">{tm.noFacts}</p>
              )}
            </div>
            {out.needs_team === true ? (
              <p role="note" className="mt-3 flex items-center gap-2 rounded-md bg-warn-soft p-2 text-sm text-foreground" data-testid="needs-team">
                <Users className="size-4 shrink-0 text-warn" aria-hidden />
                {wa.ai.needsTeam}
              </p>
            ) : null}
            <FlagChips flags={flags} className="mt-2" />
          </AiCard>
        ) : null}
      </div>
    </Panel>
  );
}
