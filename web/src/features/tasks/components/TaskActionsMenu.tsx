// Row/card menu of a task: snooze presets (1 / 2 / 3), complete or reopen, cancel, assign to me or to a user,
// edit, delete (with a confirmation dialog).

import { Ban, Check, EllipsisVertical, Pencil, RotateCcw, Trash2, UserMinus, UserRound, UsersRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCurrentUser } from "@/features/auth/api";
import { useUserOptions } from "@/features/shared-crm/api";
import { SnoozeItems } from "@/features/shared-crm/components/TaskRow";
import { crm } from "@/features/shared-crm/i18n";
import { snoozeDigitHandler, useSnoozeAction } from "@/features/shared-crm/snooze";
import type { Task } from "@/features/shared-crm/types";
import { useDeleteTask } from "@/features/tasks/api";
import { tx } from "@/features/tasks/i18n";
import { useTaskStatusActions } from "@/features/tasks/useTaskActions";

const UNASSIGNED = "__unassigned";

interface TaskActionsMenuProps {
  task: Task;
  onEdit?: (task: Task) => void;
  className?: string;
}

export function TaskActionsMenu({ task, onEdit, className }: TaskActionsMenuProps) {
  const me = useCurrentUser();
  const users = useUserOptions();
  const actions = useTaskStatusActions();
  const snooze = useSnoozeAction();
  const del = useDeleteTask();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const open = task.status === "open";
  const pickSnooze = (preset: Parameters<typeof snooze>[1]) => {
    setMenuOpen(false);
    snooze(task, preset);
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={crm.tasks.taskActions(task.title)} className={className}>
            <EllipsisVertical aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" onKeyDown={open ? snoozeDigitHandler(pickSnooze) : undefined}>
          {open ? (
            <>
              <SnoozeItems onPick={pickSnooze} />
              <DropdownMenuSeparator />
            </>
          ) : null}
          {task.status === "done" ? null : (
            <DropdownMenuItem onSelect={() => actions.complete(task)}>
              <Check aria-hidden />
              {tx.actions.complete}
            </DropdownMenuItem>
          )}
          {open ? null : (
            <DropdownMenuItem onSelect={() => actions.reopen(task)}>
              <RotateCcw aria-hidden />
              {tx.actions.reopen}
            </DropdownMenuItem>
          )}
          {task.status === "cancelled" ? null : (
            <DropdownMenuItem onSelect={() => actions.cancel(task)}>
              <Ban aria-hidden />
              {tx.actions.cancel}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {me && task.assignee_user_id !== me.id ? (
            <DropdownMenuItem onSelect={() => actions.assign(task, me.id, me.name)}>
              <UserRound aria-hidden />
              {tx.actions.assignMe}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <UsersRound aria-hidden />
              {tx.actions.assignTo}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-52 overflow-y-auto">
              <DropdownMenuRadioGroup
                value={task.assignee_user_id ?? UNASSIGNED}
                onValueChange={(v) => {
                  const id = v === UNASSIGNED ? null : v;
                  if (id === (task.assignee_user_id ?? null)) return;
                  actions.assign(task, id, (users.data ?? []).find((u) => u.id === id)?.name ?? null);
                }}
              >
                {(users.data ?? []).map((u) => (
                  <DropdownMenuRadioItem key={u.id} value={u.id}>
                    <span className="truncate">{u.name}</span>
                  </DropdownMenuRadioItem>
                ))}
                <DropdownMenuRadioItem value={UNASSIGNED}>
                  <UserMinus aria-hidden />
                  {tx.actions.unassign}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {onEdit ? (
            <DropdownMenuItem onSelect={() => onEdit(task)}>
              <Pencil aria-hidden />
              {tx.actions.edit}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden />
            {tx.actions.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={tx.actions.deleteTitle}
        description={<span className="break-words">{tx.actions.deleteQuestion(task.title)}</span>}
        confirmLabel={tx.actions.deleteConfirm}
        variant="danger"
        onConfirm={() => del.mutateAsync(task.id).then(() => void toast.success(tx.actions.deleted))}
      />
    </>
  );
}
