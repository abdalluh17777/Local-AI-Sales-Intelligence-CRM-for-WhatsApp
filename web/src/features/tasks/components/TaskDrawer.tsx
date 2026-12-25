// Create/edit drawer for a task. Used by the tasks screen, Today and the company page:
//   <TaskDrawer open onOpenChange taskId? defaults? onSaved? />
// New task: POST /api/tasks with the caller's defaults (assignee = current user unless given). Edit: GET then
// PATCH /api/tasks/{id}, plus complete/reopen and delete. Errors show inline (message_ar).

import { Check, RotateCcw, Trash2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/features/auth/api";
import { Drawer } from "@/features/shared-crm/components/Drawer";
import { crm } from "@/features/shared-crm/i18n";
import type { Task, TaskCreate } from "@/features/shared-crm/types";
import { useCreateTask, useDeleteTask, useTaskDetail, useUpdateTask } from "@/features/tasks/api";
import { TaskForm } from "@/features/tasks/components/TaskForm";
import { tx } from "@/features/tasks/i18n";
import { valuesFromDefaults, valuesFromTask } from "@/features/tasks/taskForm";
import { useTaskStatusActions } from "@/features/tasks/useTaskActions";
import { VoiceMemoButton } from "@/features/voice/VoiceMemoButton";
import { useDelayedFlag } from "@/lib/hooks";

export interface TaskDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this task; null/undefined creates a new one. */
  taskId?: string | null;
  /** Prefilled values for a new task (links to company/contact/deal, kind, due…), plus labels for the pickers. */
  defaults?: Partial<TaskCreate> & { company_name?: string | null; contact_name?: string | null; deal_title?: string | null };
  onSaved?: (task: Task) => void;
}

function FormSkeleton() {
  const shown = useDelayedFlag(true);
  if (!shown) return null;
  return (
    <div className="flex flex-col gap-4" aria-busy>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
    </div>
  );
}

export function TaskDrawer({ open, onOpenChange, taskId, defaults, onSaved }: TaskDrawerProps) {
  const me = useCurrentUser();
  const formId = useId();
  // Keep the edited task while the drawer animates closed (callers often clear taskId together with `open`).
  const requested = taskId ?? null;
  const [shownId, setShownId] = useState(requested);
  if (open && requested !== shownId) setShownId(requested);
  const editId = open ? requested : shownId;

  const task = useTaskDetail(editId, open);
  const create = useCreateTask();
  const update = useUpdateTask();
  const del = useDeleteTask();
  const actions = useTaskStatusActions();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saving = create.isPending || update.isPending;
  const current = editId ? task.data : undefined;

  const close = () => onOpenChange(false);
  const saved = (t: Task, message: string) => {
    toast.success(message);
    onSaved?.(t);
    close();
  };
  const save = (body: TaskCreate) =>
    editId
      ? update.mutateAsync({ id: editId, ...body }).then((t) => saved(t, tx.drawer.saved))
      : create.mutateAsync(body).then((t) => saved(t, tx.drawer.created));

  let content: ReactNode;
  if (!editId) {
    content = <TaskForm key="new" formId={formId} initial={valuesFromDefaults(defaults, me)} onSubmit={save} />;
  } else if (task.data) {
    content = <TaskForm key={task.data.id} formId={formId} initial={valuesFromTask(task.data)} task={task.data} onSubmit={save} />;
  } else if (task.isError) {
    content = <ErrorState title={tx.drawer.notFound} error={task.error} onRetry={() => void task.refetch()} />;
  } else {
    content = <FormSkeleton />;
  }

  const busy = current ? actions.isBusy(current.id) : false;
  const memoCompany = current?.company_id ?? (editId ? null : (defaults?.company_id ?? null));
  const footer = (
    <>
      {memoCompany ? (
        <VoiceMemoButton
          size="default"
          target={{ companyId: memoCompany, contactId: current?.contact_id ?? defaults?.contact_id ?? null, dealId: current?.deal_id ?? defaults?.deal_id ?? null }}
        />
      ) : null}
      {current ? (
        <div className="me-auto flex flex-wrap items-center gap-2">
          {current.status !== "open" ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => actions.reopen(current, (t) => saved(t, crm.tasks.reopened))}>
              <RotateCcw aria-hidden />
              {crm.tasks.reopen}
            </Button>
          ) : (
            <Button type="button" variant="outline" disabled={busy} onClick={() => actions.complete(current, (t) => saved(t, crm.tasks.completed))}>
              <Check aria-hidden />
              {crm.tasks.complete}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-bad hover:text-bad"
            aria-label={tx.actions.delete}
            title={tx.actions.delete}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ) : null}
      <Button type="button" variant="outline" onClick={close}>
        {crm.common.cancel}
      </Button>
      <Button type="submit" form={formId} disabled={saving || Boolean(editId && !current)}>
        {saving ? crm.common.saving : editId ? tx.drawer.save : tx.drawer.create}
      </Button>
    </>
  );

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title={editId ? tx.drawer.editTitle : tx.drawer.newTitle}
        description={tx.drawer.description}
        footer={footer}
        testId="task-drawer"
      >
        {content}
      </Drawer>
      {current ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={tx.actions.deleteTitle}
          description={<span className="break-words">{tx.actions.deleteQuestion(current.title)}</span>}
          confirmLabel={tx.actions.deleteConfirm}
          variant="danger"
          onConfirm={() =>
            del.mutateAsync(current.id).then(() => {
              toast.success(tx.actions.deleted);
              close();
            })
          }
        />
      ) : null}
    </>
  );
}
