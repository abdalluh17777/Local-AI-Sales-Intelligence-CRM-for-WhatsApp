import { BadgeCheck, Building, ExternalLink, Handshake, Link2, ListTodo, Star, UserRound, UserRoundSearch } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ClassBadge } from "@/components/ClassBadge";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAssign, useCompanyCard, useCompanyDeals, useCompanyTasks, useSetState } from "@/features/inbox/api";
import { AiPanel } from "@/features/inbox/components/AiPanel";
import { AttachDialog } from "@/features/inbox/components/AttachDialog";
import { ti } from "@/features/inbox/i18n";
import { isPhoneKind } from "@/features/shared-crm/channels";
import { useUserOptions } from "@/features/shared-wa/api";
import { RelativeTime, SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Contact, Conversation } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

function Card({ icon: Icon, title, children, action, testId }: { icon: typeof Building; title: string; children: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card p-3" data-testid={testId}>
      <header className="flex items-center gap-2">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        <h3 className="min-w-0 flex-1 text-meta font-semibold text-muted-foreground">{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function ContactBlock({ contact }: { contact: Contact }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium" dir="auto">
          {contact.full_name}
        </span>
        {contact.is_decision_maker ? (
          <span className="inline-flex items-center gap-1 rounded-sm bg-brand-soft px-1.5 py-0.5 text-meta text-brand">
            <Star className="size-3" aria-hidden />
            {ti.decisionMaker}
          </span>
        ) : null}
      </div>
      {contact.role ? (
        <span className="text-sm text-muted-foreground" dir="auto">
          {contact.role}
        </span>
      ) : null}
      <ul className="mt-1 flex flex-col gap-1">
        {(contact.channels ?? [])
          .filter((ch) => isPhoneKind(ch.kind) || ch.kind === "email")
          .map((ch) => (
            <li key={ch.id} className="flex items-center gap-2 text-sm">
              <Ltr className="tabular">{ch.value_e164 ?? ch.value_raw}</Ltr>
              {ch.wa_exists ? (
                <span className="inline-flex items-center gap-1 text-meta text-ok" title={ti.verified}>
                  <BadgeCheck className="size-3.5" aria-hidden />
                  {ti.verified}
                </span>
              ) : isPhoneKind(ch.kind) ? (
                <span className="text-meta text-muted-foreground">{ti.notVerified}</span>
              ) : null}
            </li>
          ))}
      </ul>
    </div>
  );
}

/** Side panel (DESIGN.md 4.2): company and contact cards, deal, tasks, state/assignee, AI cards. */
export function SidePanel({ conversation, onUseText, className }: { conversation: Conversation; onUseText: (text: string, suggestionId?: string | null) => void; className?: string }) {
  const company = useCompanyCard(conversation.company_id);
  const deals = useCompanyDeals(conversation.company_id);
  const tasks = useCompanyTasks(conversation.company_id);
  const users = useUserOptions();
  const setState = useSetState(conversation.id);
  const assign = useAssign(conversation.id);
  const [attaching, setAttaching] = useState(false);
  const contact = company.data?.contacts?.find((c) => c.id === conversation.contact_id) ?? null;
  const unknown = conversation.is_unknown || !conversation.company_id;

  return (
    <aside aria-label={ti.panelLabel} className={cn("flex min-h-0 flex-col gap-3 overflow-y-auto bg-surface-2/40 p-3", className)} data-testid="side-panel">
      {unknown ? (
        <Card
          icon={UserRoundSearch}
          title={ti.unknownCard}
          testId="unknown-card"
          action={
            <Button size="sm" onClick={() => setAttaching(true)} data-testid="attach-open">
              <Link2 aria-hidden />
              {ti.attachToCompany}
            </Button>
          }
        >
          {conversation.phone ? <Ltr className="text-sm font-medium tabular">{conversation.phone}</Ltr> : null}
          {conversation.push_name || conversation.ai_summary ? (
            <p className="text-sm">
              <span className="text-muted-foreground">{ti.pushName}: </span>
              <span dir="auto">{conversation.push_name ?? conversation.ai_summary}</span>
            </p>
          ) : null}
        </Card>
      ) : (
        <>
          <Card
            icon={Building}
            title={ti.company}
            testId="company-card"
            action={
              conversation.company_id ? (
                <Button asChild size="icon-sm" variant="ghost" aria-label={ti.openCompany}>
                  <Link to={`/companies/${conversation.company_id}`}>
                    <ExternalLink aria-hidden />
                  </Link>
                </Button>
              ) : null
            }
          >
            {company.isPending ? (
              <Skeleton className="h-10 w-full" />
            ) : company.data ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <Link to={`/companies/${company.data.id}`} className="min-w-0 flex-1 truncate font-semibold hover:underline" dir="auto">
                    {company.data.name}
                  </Link>
                  <ClassBadge value={company.data.audit_class} />
                </div>
                <dl className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <dt className="text-meta text-muted-foreground">{ti.score}</dt>
                    <dd className="tabular">{formatNumber(company.data.fit_score)}</dd>
                  </div>
                  <div>
                    <dt className="text-meta text-muted-foreground">{ti.city}</dt>
                    <dd>{company.data.city ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-meta text-muted-foreground">{ti.stage}</dt>
                    <dd>{labelOf(wa.lifecycle, company.data.lifecycle_stage)}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="text-sm" dir="auto">
                {conversation.company_name}
              </p>
            )}
          </Card>

          <Card icon={UserRound} title={ti.contact} testId="contact-card">
            {contact ? <ContactBlock contact={contact} /> : <p className="text-sm" dir="auto">{conversation.contact_name ?? "—"}</p>}
          </Card>

          <Card icon={Handshake} title={ti.deals}>
            {deals.data?.length ? (
              <ul className="flex flex-col gap-1">
                {deals.data.map((d) => (
                  <li key={d.id}>
                    <Link to={`/deals/${d.id}`} className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-2 py-1 text-sm hover:bg-surface-2/70" data-testid="deal-chip">
                      <span className="truncate" dir="auto">
                        {d.title}
                      </span>
                      <span className="shrink-0 text-meta text-muted-foreground">
                        {d.stage_name ?? "—"}
                        {d.value_sar ? <span className="ms-1 tabular">· {wa.common.sar(formatNumber(d.value_sar))}</span> : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{ti.noDeals}</p>
            )}
          </Card>

          <Card icon={ListTodo} title={ti.tasks}>
            {tasks.data?.length ? (
              <ul className="flex flex-col gap-1">
                {tasks.data.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className={cn("truncate", t.is_overdue && "text-bad")} dir="auto">
                      {t.title}
                    </span>
                    <RelativeTime value={t.due_at} className="text-meta text-muted-foreground" />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{ti.noTasks}</p>
            )}
          </Card>
        </>
      )}

      <div className="grid grid-cols-2 gap-2">
        <SimpleSelect
          size="sm"
          label={ti.conversationState}
          value={conversation.state === "opted_out" ? null : conversation.state}
          placeholder={labelOf(wa.conversationState, conversation.state)}
          disabled={conversation.state === "opted_out" || setState.isPending}
          onChange={(v) => v && setState.mutate(v, { onSuccess: () => toast.success(ti.stateSaved) })}
          options={optionsOf(wa.conversationState, ["new", "awaiting_reply", "replied", "engaged", "closed"])}
          testId="state-select"
        />
        <SimpleSelect
          size="sm"
          label={ti.assignee}
          value={conversation.assigned_user_id}
          noneLabel={ti.unassigned}
          disabled={assign.isPending}
          onChange={(v) => assign.mutate(v, { onSuccess: () => toast.success(ti.assignedTo) })}
          options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
          testId="assign-select"
        />
      </div>

      <AiPanel conversation={conversation} currentStage={company.data?.lifecycle_stage} onUseText={onUseText} />
      {attaching ? <AttachDialog conversation={conversation} open={attaching} onOpenChange={setAttaching} /> : null}
    </aside>
  );
}
