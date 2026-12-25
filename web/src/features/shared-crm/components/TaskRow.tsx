// One task as a compact row (Today lanes, company tab, tasks list): complete toggle, title, kind, due time
// (overdue in red with an icon), priority, company link, assignee and an actions menu (snooze presets, assign
// to me, reopen, edit).

import {
  AlarmClock,
  Building2,
  Check,
  Circle,
  CircleCheck,
  Clock,
  EllipsisVertical,
  Pencil,
  RotateCcw,
  UserRound,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/features/auth/api";
import type { SnoozePreset } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { SNOOZE_PRESETS, snoozeDigitHandler, useSnoozeAction } from "@/features/shared-crm/snooze";
import type { Task } from "@/features/shared-crm/types";
import { useAssignTask, useCompleteTask, useReopenTask } from "@/features/tasks/api";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

const PRIORITY_DOT: Record<string, string> = { high: "bg-bad", medium: "bg-warn", low: "bg-faint" };

/** Snooze presets as menu items (1 / 2 / 3 also select them while the menu is open). */
export function SnoozeItems({ onPick }: { onPick: (preset: SnoozePreset) => void }) {
  return (
    <>
      <DropdownMenuLabel>{crm.tasks.snoozeTo}</DropdownMenuLabel>
      {SNOOZE_PRESETS.map((p) => (
        <DropdownMenuItem key={p.key} onSelect={() => onPick(p.key)}>
          <AlarmClock aria-hidden />
          {p.label}
          <DropdownMenuShortcut dir="ltr">{p.digit}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
    </>
  );
}

export function TaskDue({
  task,
  className,
}: {
  task: Pick<Task, "due_at" | "is_overdue" | "status">;
  className?: string;
}) {
  if (!task.due_at) return <span className={cn("text-meta text-muted-foreground", className)}>{crm.tasks.noDue}</span>;
  const overdue = task.is_overdue && task.status === "open";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-meta",
        overdue ? "font-medium text-bad" : "text-muted-foreground",
        className,
      )}
    >
      {overdue ? <AlarmClock className="size-3.5" aria-hidden /> : <Clock className="size-3.5" aria-hidden />}
      {overdue ? <span className="sr-only">{crm.tasks.overdue}</span> : null}
      <time dateTime={task.due_at} title={formatDateTime(task.due_at)}>
        {formatRelative(task.due_at)}
      </time>
    </span>
  );
}

interface TaskRowProps {
  task: Task;
  onOpen?: (task: Task) => void;
  showCompany?: boolean;
  showAssignee?: boolean;
  /** Extra content at the end (e.g. a lane hint). */
  extra?: ReactNode;
  className?: string;
}

export function TaskRow({ task, onOpen, showCompany = true, showAssignee = true, extra, className }: TaskRowProps) {
  const me = useCurrentUser();
  const complete = useCompleteTask();
  const reopen = useReopenTask();
  const assign = useAssignTask();
  const snooze = useSnoozeAction();
  const [menuOpen, setMenuOpen] = useState(false);
  const done = task.status === "done";
  const pickSnooze = (p: SnoozePreset) => {
    setMenuOpen(false);
    snooze(task, p);
  };

  function toggle() {
    if (done) reopen.mutate(task.id, { onSuccess: () => toast.success(crm.tasks.reopened) });
    else
      complete.mutate(task.id, {
        onSuccess: (res) =>
          toast.success(res?.next_task ? `${crm.tasks.completed} · ${crm.tasks.nextCreated}` : crm.tasks.completed),
      });
  }

  return (
    <div className={cn("flex min-w-0 items-start gap-2 py-2", className)} data-testid="task-row" data-task-id={task.id}>
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={`${done ? crm.tasks.reopen : crm.tasks.complete}: ${task.title}`}
        onClick={toggle}
        disabled={complete.isPending || reopen.isPending}
        className="mt-0.5 shrink-0 rounded-full text-muted-foreground hover:text-ok disabled:opacity-50"
      >
        {done ? <CircleCheck className="size-5 text-ok" aria-hidden /> : <Circle className="size-5" aria-hidden />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", PRIORITY_DOT[task.priority] ?? "bg-faint")} />
          <span className="sr-only">
            {crm.tasks.priority}: {crm.taskPriority[task.priority] ?? task.priority}
          </span>
          {onOpen ? (
            <button
              type="button"
              onClick={() => onOpen(task)}
              className={cn(
                "min-w-0 truncate text-start text-sm font-medium hover:underline",
                done && "text-muted-foreground line-through",
              )}
              dir="auto"
            >
              {task.title}
            </button>
          ) : (
            <span
              className={cn("min-w-0 truncate text-sm font-medium", done && "text-muted-foreground line-through")}
              dir="auto"
            >
              {task.title}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="text-meta text-muted-foreground">{crm.taskKind[task.kind] ?? task.kind}</span>
          <TaskDue task={task} />
          {showCompany && task.company_id ? (
            <Link
              to={`/companies/${task.company_id}`}
              className="inline-flex min-w-0 items-center gap-1 text-meta text-muted-foreground hover:text-foreground hover:underline"
            >
              <Building2 className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{task.company_name ?? crm.common.company}</span>
            </Link>
          ) : null}
          {showAssignee && task.assignee_name ? (
            <span className="inline-flex items-center gap-1 text-meta text-muted-foreground">
              <UserRound className="size-3.5" aria-hidden />
              {task.assignee_name}
            </span>
          ) : null}
          {extra}
        </div>
      </div>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={crm.tasks.taskActions(task.title)}>
            <EllipsisVertical aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52" onKeyDown={snoozeDigitHandler(pickSnooze)}>
          {!done ? <SnoozeItems onPick={pickSnooze} /> : null}
          {!done ? <DropdownMenuSeparator /> : null}
          {done ? (
            <DropdownMenuItem onSelect={toggle}>
              <RotateCcw aria-hidden />
              {crm.tasks.reopen}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={toggle}>
              <Check aria-hidden />
              {crm.tasks.complete}
            </DropdownMenuItem>
          )}
          {me && task.assignee_user_id !== me.id ? (
            <DropdownMenuItem onSelect={() => assign.mutate({ id: task.id, user_id: me.id })}>
              <UserRound aria-hidden />
              {`${crm.tasks.assignee}: ${crm.common.me}`}
            </DropdownMenuItem>
          ) : null}
          {onOpen ? (
            <DropdownMenuItem onSelect={() => onOpen(task)}>
              <Pencil aria-hidden />
              {crm.common.edit}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
