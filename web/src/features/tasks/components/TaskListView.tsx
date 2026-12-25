// قائمة: server-side paginated and sorted table of tasks (GET /api/tasks with the URL filters).

import { getCoreRowModel, useReactTable, type ColumnDef, type SortingState, type Updater } from "@tanstack/react-table";
import { ListTodo, Plus, X } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { TaskDue } from "@/features/shared-crm/components/TaskRow";
import { crm } from "@/features/shared-crm/i18n";
import type { Task } from "@/features/shared-crm/types";
import { useTasks, type TaskFilter } from "@/features/tasks/api";
import { TaskActionsMenu } from "@/features/tasks/components/TaskActionsMenu";
import { KindLabel, PriorityBadge, TaskStatusChip } from "@/features/tasks/components/TaskBits";
import { baseApiFilter, hasActiveFilters, PAGE_SIZES, sortToState, stateToSort } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import type { TaskUrlApi } from "@/features/tasks/useTaskUrlState";
import { useTaskStatusActions } from "@/features/tasks/useTaskActions";
import { formatNumber } from "@/lib/format";
import { useTableDensity } from "@/lib/hooks";
import { cn } from "@/lib/utils";

function CompleteCheckbox({ task }: { task: Task }) {
  const actions = useTaskStatusActions();
  const done = task.status === "done";
  return (
    <Checkbox
      checked={done}
      disabled={actions.isBusy(task.id)}
      onCheckedChange={() => actions.toggle(task)}
      aria-label={`${done ? crm.tasks.reopen : crm.tasks.complete}: ${task.title}`}
      className="size-5 rounded-full"
    />
  );
}

interface TaskListViewProps {
  state: TaskUrlApi;
  /** Debounced search text. */
  q: string;
  onOpen: (task: Task) => void;
  onNew: () => void;
  onClearFilters: () => void;
}

export function TaskListView({ state, q, onOpen, onNew, onClearFilters }: TaskListViewProps) {
  const { filters, page, pageSize, sort, update } = state;
  const filter: TaskFilter = {
    ...baseApiFilter(filters, q),
    status: filters.status.length ? filters.status : undefined,
    page,
    page_size: pageSize,
    sort: sort ?? undefined,
  };
  const tasks = useTasks(filter);
  const [density, setDensity] = useTableDensity("tasks");
  const sorting = sortToState(sort);

  const columns = useMemo<ColumnDef<Task>[]>(
    () => [
      {
        id: "done",
        header: () => <span className="sr-only">{tx.list.done}</span>,
        size: 44,
        enableSorting: false,
        cell: ({ row }) => <CompleteCheckbox task={row.original} />,
      },
      {
        id: "title",
        accessorKey: "title",
        header: tx.list.title,
        cell: ({ row }) => {
          const t = row.original;
          return (
            <div className="flex min-w-0 max-w-[28rem] items-center gap-2">
              <button
                type="button"
                onClick={() => onOpen(t)}
                className={cn(
                  "min-w-0 truncate text-start font-medium hover:underline",
                  t.status === "done" && "text-muted-foreground line-through",
                )}
                dir="auto"
                title={t.title}
              >
                {t.title}
              </button>
              {t.status === "cancelled" ? <TaskStatusChip status={t.status} /> : null}
              {t.recurrence_rule ? (
                <span className="shrink-0 rounded-sm bg-surface-2 px-1.5 text-meta text-muted-foreground">
                  {crm.recurrence[t.recurrence_rule] ?? t.recurrence_rule}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "kind",
        header: tx.list.kind,
        enableSorting: false,
        cell: ({ row }) => <KindLabel kind={row.original.kind} />,
      },
      {
        id: "priority",
        accessorKey: "priority",
        header: tx.list.priority,
        cell: ({ row }) => <PriorityBadge priority={row.original.priority} />,
      },
      {
        id: "due_at",
        accessorKey: "due_at",
        header: tx.list.due,
        cell: ({ row }) => <TaskDue task={row.original} />,
      },
      {
        id: "company",
        header: tx.list.company,
        enableSorting: false,
        cell: ({ row }) => {
          const t = row.original;
          if (!t.company_id) return <span className="text-faint">{crm.common.none}</span>;
          return (
            <Link to={`/companies/${encodeURIComponent(t.company_id)}`} className="inline-block max-w-56 truncate align-middle hover:underline" dir="auto">
              {t.company_name ?? crm.common.company}
            </Link>
          );
        },
      },
      {
        id: "assignee",
        header: tx.list.assignee,
        enableSorting: false,
        cell: ({ row }) =>
          row.original.assignee_name ? (
            <span dir="auto">{row.original.assignee_name}</span>
          ) : (
            <span className="text-muted-foreground">{tx.list.unassigned}</span>
          ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{tx.list.actions}</span>,
        size: 52,
        enableSorting: false,
        cell: ({ row }) => <TaskActionsMenu task={row.original} onEdit={onOpen} />,
      },
    ],
    [onOpen],
  );

  const onSortingChange = (updater: Updater<SortingState>) => {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    update({ sort: stateToSort(next) });
  };

  const table = useReactTable({
    data: tasks.data?.items ?? [],
    columns,
    getRowId: (t) => t.id,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    enableSortingRemoval: true,
    state: { sorting },
    onSortingChange,
  });

  const total = tasks.data?.total ?? 0;
  const filtered = hasActiveFilters(filters);

  return (
    <div className="flex flex-col gap-2">
      <DataTableShell
        table={table}
        label={tx.list.label}
        isLoading={tasks.isPending}
        error={tasks.isError ? tasks.error : undefined}
        onRetry={() => void tasks.refetch()}
        density={density}
        onDensityChange={setDensity}
        toolbar={
          <span className="text-sm text-muted-foreground tabular" aria-live="polite">
            {tasks.data ? tx.list.count(total, formatNumber(total)) : null}
          </span>
        }
        empty={
          <EmptyState
            compact
            icon={ListTodo}
            className="border-0"
            title={tx.list.empty}
            description={tx.list.emptyHint}
            action={
              filtered ? (
                <Button variant="outline" size="sm" onClick={onClearFilters}>
                  <X aria-hidden />
                  {tx.filters.clear}
                </Button>
              ) : (
                <Button size="sm" onClick={onNew}>
                  <Plus aria-hidden />
                  {tx.newTask}
                </Button>
              )
            }
          />
        }
      />
      {tasks.data && total > 0 ? (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          sizes={PAGE_SIZES}
          onPageChange={(p) => update({ page: p > 1 ? String(p) : null })}
          onPageSizeChange={(s) => update({ size: String(s) })}
        />
      ) : null}
    </div>
  );
}
