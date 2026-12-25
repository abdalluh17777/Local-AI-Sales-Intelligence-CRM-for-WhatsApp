// Fields of the task drawer. The drawer owns the footer (its submit button targets this form by id), the
// mutations and the edit-mode actions; this component owns the field values, validation and the inline error.

import { CircleAlert } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import { CompanyPicker, ContactPicker, DealPicker, UserPicker } from "@/features/shared-crm/components/Pickers";
import { crm } from "@/features/shared-crm/i18n";
import type { Task, TaskCreate, TaskKind, TaskPriority, TaskRecurrence } from "@/features/shared-crm/types";
import { TaskStatusChip } from "@/features/tasks/components/TaskBits";
import { KIND_OPTIONS, PRIORITY_OPTIONS, RECURRENCE_OPTIONS } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import { bodyFromValues, reminderAfterDue, type TaskFormValues } from "@/features/tasks/taskForm";
import { errorMessage } from "@/lib/api/client";
import { formatDateTime } from "@/lib/format";

interface TaskFormProps {
  formId: string;
  initial: TaskFormValues;
  /** Edit mode: the stored task (status and dates are shown above the fields). */
  task?: Task;
  /** Saves; a rejected promise shows its Arabic message inline. */
  onSubmit: (body: TaskCreate) => Promise<unknown>;
}

export function TaskForm({ formId, initial, task, onSubmit }: TaskFormProps) {
  const [v, setV] = useState<TaskFormValues>(initial);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const set = <K extends keyof TaskFormValues>(key: K, value: TaskFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!v.title.trim()) {
      setTitleError(tx.drawer.titleRequired);
      titleRef.current?.focus();
      return;
    }
    setTitleError(null);
    setServerError(null);
    onSubmit(bodyFromValues(v)).catch((err: unknown) => setServerError(errorMessage(err)));
  }

  return (
    <form id={formId} onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="task-form">
      {task ? (
        <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <dt className="sr-only">{tx.drawer.status}</dt>
            <dd>
              <TaskStatusChip status={task.status} />
            </dd>
          </div>
          <div className="flex items-center gap-1">
            <dt>{tx.drawer.createdAt}</dt>
            <dd className="tabular">{formatDateTime(task.created_at)}</dd>
          </div>
          {task.completed_at ? (
            <div className="flex items-center gap-1">
              <dt>{tx.drawer.completedAt}</dt>
              <dd className="tabular">{formatDateTime(task.completed_at)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {serverError ? (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-bad/30 bg-bad-soft p-3 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
          <span>{serverError}</span>
        </div>
      ) : null}

      <Field label={tx.drawer.title} required error={titleError}>
        {(id) => (
          <Input
            id={id}
            ref={titleRef}
            value={v.title}
            onChange={(e) => {
              set("title", e.target.value);
              if (titleError && e.target.value.trim()) setTitleError(null);
            }}
            placeholder={tx.drawer.titlePlaceholder}
            maxLength={300}
            autoFocus={!task}
            aria-invalid={titleError ? true : undefined}
            aria-required
            className="bidi-auto"
            dir="auto"
          />
        )}
      </Field>

      <Field label={tx.drawer.details}>
        {(id) => (
          <Textarea
            id={id}
            value={v.description}
            onChange={(e) => set("description", e.target.value)}
            placeholder={tx.drawer.detailsPlaceholder}
            rows={3}
            maxLength={20000}
            className="bidi-auto max-h-48"
            dir="auto"
          />
        )}
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tx.drawer.due} hint={tx.drawer.dueHint}>
          {(id) => (
            <Input id={id} type="datetime-local" value={v.due} onChange={(e) => set("due", e.target.value)} className="tabular" dir="ltr" />
          )}
        </Field>
        <Field
          label={tx.drawer.reminder}
          hint={reminderAfterDue(v) ? tx.drawer.reminderAfterDue : tx.drawer.reminderHint}
        >
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={v.reminder}
              onChange={(e) => set("reminder", e.target.value)}
              className="tabular"
              dir="ltr"
            />
          )}
        </Field>
        <Field label={tx.drawer.priority}>
          {(id) => (
            <SimpleSelect id={id} value={v.priority} onChange={(p) => p && set("priority", p as TaskPriority)} options={PRIORITY_OPTIONS} />
          )}
        </Field>
        <Field label={tx.drawer.kind}>
          {(id) => <SimpleSelect id={id} value={v.kind} onChange={(k) => k && set("kind", k as TaskKind)} options={KIND_OPTIONS} />}
        </Field>
        <Field label={tx.drawer.recurrence} hint={v.recurrence ? tx.drawer.recurrenceHint : undefined}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={v.recurrence}
              onChange={(r) => set("recurrence", r as TaskRecurrence | null)}
              options={RECURRENCE_OPTIONS}
              noneLabel={crm.recurrence.none}
            />
          )}
        </Field>
        <Field label={tx.drawer.assignee}>
          {(id) => (
            <UserPicker
              id={id}
              value={v.assignee_user_id}
              valueLabel={v.assignee_name}
              onChange={(userId, name) => setV((prev) => ({ ...prev, assignee_user_id: userId, assignee_name: name }))}
              ariaLabel={tx.drawer.assignee}
            />
          )}
        </Field>
      </div>

      <fieldset className="flex flex-col gap-4 rounded-lg border p-3">
        <legend className="px-1 text-meta font-semibold text-muted-foreground">{tx.drawer.links}</legend>
        <Field label={tx.drawer.company}>
          {(id) => (
            <CompanyPicker
              id={id}
              value={v.company_id}
              valueLabel={v.company_name}
              ariaLabel={tx.drawer.company}
              testId="task-company-picker"
              onChange={(companyId, name) =>
                setV((prev) =>
                  companyId === prev.company_id
                    ? prev
                    : {
                        ...prev,
                        company_id: companyId,
                        company_name: name,
                        // Contact and deal belong to a company: a new company clears them.
                        contact_id: null,
                        contact_name: null,
                        deal_id: null,
                        deal_title: null,
                      },
                )
              }
            />
          )}
        </Field>
        <Field label={tx.drawer.contact} hint={v.company_id ? undefined : tx.drawer.contactHint}>
          {(id) => (
            <ContactPicker
              id={id}
              companyId={v.company_id}
              value={v.contact_id}
              valueLabel={v.contact_name}
              ariaLabel={tx.drawer.contact}
              onChange={(contactId, name) => setV((prev) => ({ ...prev, contact_id: contactId, contact_name: name }))}
            />
          )}
        </Field>
        <Field label={tx.drawer.deal}>
          {(id) => (
            <DealPicker
              id={id}
              companyId={v.company_id}
              value={v.deal_id}
              valueLabel={v.deal_title}
              ariaLabel={tx.drawer.deal}
              onChange={(dealId, title) => setV((prev) => ({ ...prev, deal_id: dealId, deal_title: title }))}
            />
          )}
        </Field>
      </fieldset>
    </form>
  );
}
