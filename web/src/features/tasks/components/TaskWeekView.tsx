// أسبوع: 7 Riyadh days starting on Sunday (GET /api/tasks/calendar), week navigation in the URL (?week=), today
// highlighted, tasks as compact chips (time, priority dot, title; done struck through), "إضافة" per day.
// One column per day from 768 px; below that the days stack as a list.

import { AlarmClock, ChevronLeft, ChevronRight, CircleCheck, Plus } from "lucide-react";
import { useId } from "react";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { addDays, formatDayLabel, riyadhDay, riyadhMidnight, weekday, weekStart } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import type { Task } from "@/features/shared-crm/types";
import { useTaskCalendar } from "@/features/tasks/api";
import { matchesWeekFilter, PRIORITY_DOT, weekDays, weekIncludesDone } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import type { TaskUrlApi } from "@/features/tasks/useTaskUrlState";
import { formatDate, formatDateTime, formatNumber, formatTime } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

function WeekChip({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const done = task.status === "done";
  const overdue = task.status === "open" && task.is_overdue;
  return (
    <button
      type="button"
      onClick={() => onOpen(task)}
      data-testid="week-chip"
      data-task-id={task.id}
      title={task.due_at ? `${task.title} · ${formatDateTime(task.due_at)}` : task.title}
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 rounded-md border bg-card px-2 py-1.5 text-start transition-colors hover:bg-surface-2",
        overdue && "border-bad/40 bg-bad-soft",
        done && "bg-surface-2/60",
      )}
    >
      <span className="flex w-full items-center gap-1.5 text-meta text-muted-foreground">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", PRIORITY_DOT[task.priority] ?? "bg-faint")} />
        <span className="sr-only">{`${crm.tasks.priority}: ${crm.taskPriority[task.priority] ?? task.priority}`}</span>
        {task.due_at ? (
          <time dateTime={task.due_at} className={cn("tabular", overdue && "font-medium text-bad")}>
            {formatTime(task.due_at)}
          </time>
        ) : null}
        {done ? (
          <>
            <CircleCheck className="ms-auto size-3.5 shrink-0 text-ok" aria-hidden />
            <span className="sr-only">{crm.taskStatus.done}</span>
          </>
        ) : overdue ? (
          <>
            <AlarmClock className="ms-auto size-3.5 shrink-0 text-bad" aria-hidden />
            <span className="sr-only">{crm.tasks.overdue}</span>
          </>
        ) : null}
      </span>
      <span className={cn("line-clamp-2 w-full text-sm break-words", done && "text-muted-foreground line-through")} dir="auto">
        {task.title}
      </span>
    </button>
  );
}

function DayColumn({
  day,
  isToday,
  tasks,
  loading,
  onOpen,
  onAdd,
}: {
  day: string;
  isToday: boolean;
  tasks: Task[];
  /** "blank" for the first 150 ms of loading, then skeletons. */
  loading: "skeleton" | "blank" | false;
  onOpen: (task: Task) => void;
  onAdd: (day: string) => void;
}) {
  const headingId = useId();
  const dateLabel = formatDayLabel(day, { weekday: false });
  const name = tx.week.weekdays[weekday(day)] ?? "";
  const fullLabel = `${name} ${dateLabel}`;
  return (
    <section
      aria-labelledby={headingId}
      aria-current={isToday ? "date" : undefined}
      data-testid={`week-day-${day}`}
      data-today={isToday || undefined}
      className={cn("flex min-w-0 flex-col rounded-xl border bg-surface-2/40 md:min-h-64", isToday && "border-brand ring-1 ring-brand/40")}
    >
      <header className={cn("flex items-center justify-between gap-1 border-b px-2 py-1.5", isToday && "rounded-t-xl bg-brand-soft")}>
        <h3 id={headingId} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 md:flex-col md:gap-0">
          <span className={cn("text-sm font-semibold", isToday && "text-brand")}>{name}</span>
          <span className="text-meta text-muted-foreground tabular">{dateLabel}</span>
          {isToday ? <span className="text-meta font-medium text-brand">{tx.week.today}</span> : null}
        </h3>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          onClick={() => onAdd(day)}
          aria-label={tx.week.addOn(fullLabel)}
          title={tx.week.add}
        >
          <Plus aria-hidden />
        </Button>
      </header>
      <div className="flex flex-col gap-1.5 p-1.5">
        {loading === "skeleton" ? (
          <>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-3/4" />
          </>
        ) : loading === "blank" ? null : tasks.length === 0 ? (
          <p className="px-1 py-2 text-meta text-muted-foreground">{tx.week.empty}</p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label={tx.week.dayTasks(fullLabel, tx.list.count(tasks.length, formatNumber(tasks.length)))}>
            {tasks.map((t) => (
              <li key={t.id}>
                <WeekChip task={t} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface TaskWeekViewProps {
  state: TaskUrlApi;
  q: string;
  onOpen: (task: Task) => void;
  /** "إضافة" in a day column: new task due 09:30 that day. */
  onAdd: (day: string) => void;
}

export function TaskWeekView({ state, q, onOpen, onAdd }: TaskWeekViewProps) {
  const { week, filters, update } = state;
  const today = riyadhDay();
  const thisWeek = weekStart(today);
  const days = weekDays(week);
  const from = week;
  const to = addDays(week, 6);
  const calendar = useTaskCalendar(from, to, filters.assignee ?? undefined, weekIncludesDone(filters));
  const showSkeleton = useDelayedFlag(calendar.isPending);
  const byDay = new Map<string, Task[]>(
    (calendar.data?.days ?? []).map((d) => [d.date, d.tasks.filter((t) => matchesWeekFilter(t, filters, q))]),
  );
  const weekParam = (start: string) => ({ week: start === thisWeek ? null : start });
  const goTo = (start: string) => update(weekParam(start), { keepPage: true });
  // Relative moves start from the latest requested week (quick repeated clicks add up).
  const shift = (days: number) => update((current) => weekParam(addDays(current.week, days)), { keepPage: true });

  return (
    <section aria-label={tx.week.label} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-title font-semibold tabular" aria-live="polite">
          {tx.week.range(formatDayLabel(from, { weekday: false }), formatDate(riyadhMidnight(to)))}
        </h2>
        <div className="flex items-center gap-2" role="group" aria-label={tx.week.label}>
          <Button variant="outline" size="sm" onClick={() => shift(-7)} aria-label={tx.week.prevLabel}>
            <ChevronRight className="rtl:rotate-0 ltr:rotate-180" aria-hidden />
            {tx.week.prev}
          </Button>
          <Button variant="outline" size="sm" onClick={() => goTo(thisWeek)} disabled={week === thisWeek}>
            {tx.week.thisWeek}
          </Button>
          <Button variant="outline" size="sm" onClick={() => shift(7)} aria-label={tx.week.nextLabel}>
            {tx.week.next}
            <ChevronLeft className="rtl:rotate-0 ltr:rotate-180" aria-hidden />
          </Button>
        </div>
      </div>

      {calendar.isError ? (
        <ErrorState error={calendar.error} onRetry={() => void calendar.refetch()} />
      ) : (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-7" data-testid="week-grid">
          {days.map((day) => (
            <DayColumn
              key={day}
              day={day}
              isToday={day === today}
              tasks={byDay.get(day) ?? []}
              loading={calendar.isPending ? (showSkeleton ? "skeleton" : "blank") : false}
              onOpen={onOpen}
              onAdd={onAdd}
            />
          ))}
        </div>
      )}
      <p className="text-meta text-muted-foreground">{tx.week.noDueHint}</p>
    </section>
  );
}
