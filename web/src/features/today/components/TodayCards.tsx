// Cards of the Today lanes. Each card is one focusable element (roving tabindex per lane): the keyboard acts
// on the focused card (Enter open, A approve, S hide for today, Z snooze). Buttons inside are for the mouse and
// stay out of the Tab order so Tab / Shift+Tab move between lanes (DESIGN 7).

import { AlarmClock, Building2, Check, CircleCheck, CircleHelp, EyeOff, Megaphone, MessageCircle } from "lucide-react";
import type { ReactNode } from "react";

import { ClassBadge } from "@/components/ClassBadge";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RelativeTime } from "@/features/shared-crm/components/bits";
import { SnoozeItems, TaskDue } from "@/features/shared-crm/components/TaskRow";
import type { SnoozePreset } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { snoozeDigitHandler } from "@/features/shared-crm/snooze";
import type { Conversation, NewToContact, Task } from "@/features/shared-crm/types";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import { todayText } from "@/features/today/i18n";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ShellProps {
  label: string;
  selected: boolean;
  tabIndex: number;
  itemKey: string;
  onFocus: () => void;
  onOpen: () => void;
  children: ReactNode;
  actions: ReactNode;
  testId?: string;
  keys: string;
}

function CardShell({
  label,
  selected,
  tabIndex,
  itemKey,
  onFocus,
  onOpen,
  children,
  actions,
  testId,
  keys,
}: ShellProps) {
  return (
    <article
      tabIndex={tabIndex}
      data-today-card
      data-today-key={itemKey}
      data-testid={testId}
      data-selected={selected || undefined}
      aria-label={label}
      aria-keyshortcuts={keys}
      onFocus={onFocus}
      onDoubleClick={onOpen}
      className={cn(
        "group flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 outline-none transition-shadow",
        "focus-visible:outline-none",
        selected && "ring-2 ring-primary ring-offset-0",
      )}
    >
      {children}
      <div className="flex flex-wrap items-center justify-end gap-1">{actions}</div>
    </article>
  );
}

function ActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="ghost" size="xs" tabIndex={-1} onClick={onClick} aria-label={label} title={label}>
      {children}
    </Button>
  );
}

interface CommonProps {
  selected: boolean;
  tabIndex: number;
  itemKey: string;
  onFocus: () => void;
  onOpen: () => void;
  onApprove: () => void;
  onHide: () => void;
}

export function ConversationCard({ conv, ...p }: CommonProps & { conv: Conversation }) {
  const who = conv.contact_name ?? conv.push_name ?? null;
  const intent = conv.intent ? labelOf(wa.intent, conv.intent) : null;
  return (
    <CardShell
      label={`${who ?? conv.phone ?? todayText.card.unknownSender} — ${conv.company_name ?? ""}`}
      selected={p.selected}
      tabIndex={p.tabIndex}
      itemKey={p.itemKey}
      onFocus={p.onFocus}
      onOpen={p.onOpen}
      keys="Enter A S"
      testId="today-card-conversation"
      actions={
        <>
          <ActionButton label={todayText.card.hide} onClick={p.onHide}>
            <EyeOff aria-hidden />
          </ActionButton>
          <ActionButton label={todayText.card.open} onClick={p.onOpen}>
            <MessageCircle aria-hidden />
            {todayText.card.open}
          </ActionButton>
        </>
      }
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium" dir="auto">
            {who ?? (conv.phone ? <Ltr>{conv.phone}</Ltr> : todayText.card.unknownSender)}
          </p>
          {conv.company_name ? <p className="truncate text-meta text-muted-foreground">{conv.company_name}</p> : null}
        </div>
        <RelativeTime
          value={conv.last_inbound_at ?? conv.last_activity_at}
          className="shrink-0 text-meta text-muted-foreground"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {intent ? <StatusChip tone="info" icon={MessageCircle} label={intent} /> : null}
        {conv.unread_count ? <StatusChip tone="warn" label={todayText.card.unread(conv.unread_count)} /> : null}
      </div>
      <p className="line-clamp-2 text-sm text-muted-foreground" dir="auto">
        {conv.last_message?.body ?? todayText.card.noMessage}
      </p>
    </CardShell>
  );
}

export function TaskCard({
  task,
  snoozeOpen,
  onSnoozeOpenChange,
  onSnooze,
  ...p
}: CommonProps & {
  task: Task;
  snoozeOpen: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
  onSnooze: (preset: SnoozePreset) => void;
}) {
  return (
    <CardShell
      label={`${task.title}${task.company_name ? ` — ${task.company_name}` : ""}`}
      selected={p.selected}
      tabIndex={p.tabIndex}
      itemKey={p.itemKey}
      onFocus={p.onFocus}
      onOpen={p.onOpen}
      keys="Enter A S Z"
      testId="today-card-task"
      actions={
        <>
          <ActionButton label={todayText.card.hide} onClick={p.onHide}>
            <EyeOff aria-hidden />
          </ActionButton>
          <DropdownMenu open={snoozeOpen} onOpenChange={onSnoozeOpenChange}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                tabIndex={-1}
                aria-label={todayText.card.snooze}
                title={todayText.card.snooze}
              >
                <AlarmClock aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48" onKeyDown={snoozeDigitHandler(onSnooze)}>
              <SnoozeItems onPick={onSnooze} />
            </DropdownMenuContent>
          </DropdownMenu>
          <ActionButton label={todayText.card.complete} onClick={p.onApprove}>
            <Check aria-hidden />
            {todayText.card.complete}
          </ActionButton>
        </>
      }
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={p.onOpen}
        className="min-w-0 text-start font-medium hover:underline"
        dir="auto"
      >
        {task.title}
      </button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-meta text-muted-foreground">{crm.taskKind[task.kind] ?? task.kind}</span>
        <TaskDue task={task} />
        {task.priority === "high" ? <StatusChip tone="bad" label={crm.taskPriority.high ?? "high"} /> : null}
      </div>
      {task.company_name ? (
        <p className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
          <Building2 className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{task.company_name}</span>
        </p>
      ) : null}
    </CardShell>
  );
}

export function CompanyCard({ company, ...p }: CommonProps & { company: NewToContact }) {
  const ch = company.best_channel;
  return (
    <CardShell
      label={company.name}
      selected={p.selected}
      tabIndex={p.tabIndex}
      itemKey={p.itemKey}
      onFocus={p.onFocus}
      onOpen={p.onOpen}
      keys="Enter A S"
      testId="today-card-company"
      actions={
        <>
          <ActionButton label={todayText.card.hide} onClick={p.onHide}>
            <EyeOff aria-hidden />
          </ActionButton>
          <ActionButton label={todayText.card.startCampaign} onClick={p.onApprove}>
            <Megaphone aria-hidden />
            {todayText.card.startCampaign}
          </ActionButton>
        </>
      }
    >
      <div className="flex min-w-0 items-start gap-2">
        <ClassBadge value={company.audit_class} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            tabIndex={-1}
            onClick={p.onOpen}
            className="block w-full truncate text-start font-medium hover:underline"
            dir="auto"
          >
            {company.name}
          </button>
          <p className="text-meta text-muted-foreground">
            {[
              company.city,
              company.fit_score !== null && company.fit_score !== undefined
                ? todayText.card.score(Math.round(company.fit_score))
                : null,
            ]
              .filter(Boolean)
              .join(" · ")
              .replace(/\d+/g, (d) => formatNumber(Number(d)))}
          </p>
        </div>
      </div>
      {ch ? (
        <p className="flex flex-wrap items-center gap-1.5 text-meta">
          <span className="text-muted-foreground">{crm.channelKind[ch.kind] ?? ch.kind}:</span>
          <Ltr className="font-medium tabular">{ch.value_e164 ?? "—"}</Ltr>
          {ch.wa_exists ? (
            <span className="inline-flex items-center gap-1 text-ok">
              <CircleCheck className="size-3.5" aria-hidden />
              {todayText.card.verified}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <CircleHelp className="size-3.5" aria-hidden />
              {todayText.card.notVerified}
            </span>
          )}
        </p>
      ) : null}
    </CardShell>
  );
}
