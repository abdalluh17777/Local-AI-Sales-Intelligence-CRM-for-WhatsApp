// Status changes shared by the list checkbox, board buttons, row menus and the drawer, with their toasts.

import { toast } from "sonner";

import { crm } from "@/features/shared-crm/i18n";
import type { Task } from "@/features/shared-crm/types";
import { useAssignTask, useCancelTask, useCompleteTask, useReopenTask } from "@/features/tasks/api";
import { tx } from "@/features/tasks/i18n";

type Done = (task: Task) => void;

export function useTaskStatusActions() {
  const completeM = useCompleteTask();
  const reopenM = useReopenTask();
  const cancelM = useCancelTask();
  const assignM = useAssignTask();

  const complete = (task: Pick<Task, "id">, onDone?: Done) =>
    completeM.mutate(task.id, {
      onSuccess: (res) => {
        toast.success(res.next_task ? `${crm.tasks.completed} · ${crm.tasks.nextCreated}` : crm.tasks.completed);
        onDone?.(res.task);
      },
    });
  const reopen = (task: Pick<Task, "id">, onDone?: Done) =>
    reopenM.mutate(task.id, {
      onSuccess: (t) => {
        toast.success(crm.tasks.reopened);
        onDone?.(t);
      },
    });
  const cancel = (task: Pick<Task, "id">, onDone?: Done) =>
    cancelM.mutate(task.id, {
      onSuccess: (t) => {
        toast.success(tx.actions.cancelled);
        onDone?.(t);
      },
    });

  return {
    complete,
    reopen,
    cancel,
    /** Board moves: done → /complete, open → /reopen, cancelled → PATCH status. */
    moveTo: (task: Pick<Task, "id">, status: string, onDone?: Done) =>
      status === "done" ? complete(task, onDone) : status === "open" ? reopen(task, onDone) : cancel(task, onDone),
    /** Checkbox: done ↔ open (a cancelled task becomes done). */
    toggle: (task: Pick<Task, "id" | "status">, onDone?: Done) =>
      task.status === "done" ? reopen(task, onDone) : complete(task, onDone),
    assign: (task: Pick<Task, "id">, userId: string | null, userName?: string | null) =>
      assignM.mutate(
        { id: task.id, user_id: userId },
        { onSuccess: () => toast.success(userId ? tx.actions.assigned(userName ?? "") : tx.actions.unassigned) },
      ),
    /** True while a status change of this task is on its way. */
    isBusy: (id: string) =>
      (completeM.isPending && completeM.variables === id) ||
      (reopenM.isPending && reopenM.variables === id) ||
      (cancelM.isPending && cancelM.variables === id),
  };
}
