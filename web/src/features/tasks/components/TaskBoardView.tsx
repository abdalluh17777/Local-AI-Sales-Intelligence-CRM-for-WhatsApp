// لوحة: one column per status (مفتوحة / منجزة / ملغاة) with its count. Cards move between columns with their
// buttons or the card menu (keyboard), or by dragging them with the mouse: complete → done (/complete),
// reopen → open (/reopen), cancel → PATCH status.

import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Ban, Building2, Check, RotateCcw } from "lucide-react";
import { useId } from "react";
import { Link } from "react-router";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TaskDue } from "@/features/shared-crm/components/TaskRow";
import { crm } from "@/features/shared-crm/i18n";
import type { Task, TaskStatus } from "@/features/shared-crm/types";
import { useTasks, type TaskFilter } from "@/features/tasks/api";
import { TaskActionsMenu } from "@/features/tasks/components/TaskActionsMenu";
import { KindLabel, PriorityBadge, StatusIcon } from "@/features/tasks/components/TaskBits";
import { baseApiFilter, patchParams, statusParam } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import type { TaskUrlApi } from "@/features/tasks/useTaskUrlState";
import { useTaskStatusActions } from "@/features/tasks/useTaskActions";
import { formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const BOARD_LIMIT = 50;
const SEP = "::";
const dragId = (task: Pick<Task, "id" | "status">) => `${task.id}${SEP}${task.status}`;

function parseDrag(id: string | number): { id: string; status: string } {
  const [taskId = "", status = ""] = String(id).split(SEP);
  return { id: taskId, status };
}

const statusLabel = (status: string | number | undefined) => crm.taskStatus[String(status ?? "")] ?? String(status ?? "");

/** Arabic screen-reader announcements for mouse drags (the keyboard path is the card buttons and menu). */
const ANNOUNCEMENTS: Announcements = {
  onDragStart: () => tx.board.dragStart,
  onDragOver: ({ over }) => (over ? tx.board.dragOver(statusLabel(over.id)) : undefined),
  onDragEnd: ({ over }) => (over ? tx.board.dropped(statusLabel(over.id)) : tx.board.dragCancel),
  onDragCancel: () => tx.board.dragCancel,
};

const COLUMNS: { status: TaskStatus; sort?: string }[] = [
  { status: "open" }, // API default order: due time, then priority
  { status: "done", sort: "-updated_at" },
  { status: "cancelled", sort: "-updated_at" },
];

function BoardCard({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const actions = useTaskStatusActions();
  const busy = actions.isBusy(task.id);
  const done = task.status === "done";
  // Pointer listeners only (no keyboard sensor): keyboard users move cards with the buttons below.
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({ id: dragId(task) });
  return (
    <article
      ref={setNodeRef}
      {...listeners}
      style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined}
      data-testid="board-card"
      data-task-id={task.id}
      aria-label={task.title}
      className={cn(
        "flex touch-manipulation flex-col gap-2 rounded-lg border bg-card p-3",
        isDragging && "relative z-20 cursor-grabbing opacity-90 shadow-pop",
      )}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => onOpen(task)}
          className={cn("min-w-0 flex-1 text-start text-sm font-medium break-words hover:underline", done && "text-muted-foreground line-through")}
          dir="auto"
        >
          {task.title}
        </button>
        <TaskActionsMenu task={task} onEdit={onOpen} className="-me-1 -mt-1 shrink-0" />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
        <TaskDue task={task} />
        <PriorityBadge priority={task.priority} className="text-muted-foreground" />
        <KindLabel kind={task.kind} />
      </div>
      {task.company_id ? (
        <Link
          to={`/companies/${encodeURIComponent(task.company_id)}`}
          className="inline-flex min-w-0 items-center gap-1 text-meta text-muted-foreground hover:text-foreground hover:underline"
        >
          <Building2 className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate" dir="auto">
            {task.company_name ?? crm.common.company}
          </span>
        </Link>
      ) : null}
      <div className="flex flex-wrap gap-1.5 border-t pt-2">
        {task.status === "open" ? (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => actions.complete(task)}
              aria-label={tx.actions.moveToStatus(crm.taskStatus.done ?? "", task.title)}
            >
              <Check aria-hidden />
              {tx.actions.complete}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => actions.cancel(task)}
              aria-label={tx.actions.moveToStatus(crm.taskStatus.cancelled ?? "", task.title)}
            >
              <Ban aria-hidden />
              {crm.common.cancel}
            </Button>
          </>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => actions.reopen(task)}
            aria-label={tx.actions.moveToStatus(crm.taskStatus.open ?? "", task.title)}
          >
            <RotateCcw aria-hidden />
            {tx.actions.reopen}
          </Button>
        )}
      </div>
    </article>
  );
}

function BoardColumn({
  status,
  sort,
  filter,
  listHref,
  onOpen,
}: {
  status: TaskStatus;
  sort?: string;
  filter: TaskFilter;
  listHref: string;
  onOpen: (task: Task) => void;
}) {
  const headingId = useId();
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const tasks = useTasks({ ...filter, status: [status], page: 1, page_size: BOARD_LIMIT, sort });
  const showSkeleton = useDelayedFlag(tasks.isPending);
  const items = tasks.data?.items ?? [];
  const total = tasks.data?.total ?? 0;
  const label = crm.taskStatus[status] ?? status;

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      data-testid={`board-column-${status}`}
      className={cn(
        "flex min-w-0 flex-col rounded-xl border bg-surface-2/50 transition-colors",
        isOver && "border-brand/60 bg-brand-soft",
      )}
    >
      <header className="flex items-center gap-2 border-b px-3 py-2.5">
        <StatusIcon status={status} />
        <h2 id={headingId} className="text-sm font-semibold">
          {label}
        </h2>
        <span className="rounded-sm bg-card px-1.5 text-meta font-semibold text-muted-foreground tabular" data-testid="board-count">
          {tasks.data ? formatNumber(total) : "…"}
        </span>
      </header>
      <div className="flex flex-col gap-2 p-2">
        {tasks.isError ? (
          <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
        ) : tasks.isPending ? (
          showSkeleton ? (
            Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24 w-full rounded-lg" />)
          ) : null
        ) : items.length === 0 ? (
          <p className="px-1 py-6 text-center text-sm text-muted-foreground">{tx.board.empty}</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={label}>
            {items.map((t) => (
              <li key={t.id}>
                <BoardCard task={t} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        )}
        {total > items.length ? (
          <Link to={listHref} className="px-1 py-1 text-meta text-brand hover:underline">
            {tx.board.more(formatNumber(total - items.length))}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

interface TaskBoardViewProps {
  state: TaskUrlApi;
  q: string;
  /** Current URL query, used to build "show the rest in the list" links. */
  search: URLSearchParams;
  onOpen: (task: Task) => void;
}

export function TaskBoardView({ state, q, search, onOpen }: TaskBoardViewProps) {
  const filter = baseApiFilter(state.filters, q);
  const actions = useTaskStatusActions();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = parseDrag(active.id);
    const to = over ? String(over.id) : null;
    if (!to || to === from.status) return;
    actions.moveTo({ id: from.id }, to);
  };
  return (
    <div className="flex flex-col gap-2">
      {state.filters.overdue ? <p className="text-meta text-muted-foreground">{tx.board.overdueOnly}</p> : null}
      <DndContext sensors={sensors} onDragEnd={onDragEnd} accessibility={{ announcements: ANNOUNCEMENTS, screenReaderInstructions: { draggable: tx.board.dragHint } }}>
        <div className="grid gap-4 md:grid-cols-3" aria-label={tx.board.label} role="group">
          {COLUMNS.map((c) => (
            <BoardColumn
              key={c.status}
              status={c.status}
              sort={c.sort}
              filter={filter}
              onOpen={onOpen}
              listHref={`?${patchParams(search, { view: null, status: statusParam([c.status]), page: null }).toString()}`}
            />
          ))}
        </div>
      </DndContext>
    </div>
  );
}
