import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { FIELD_TYPES, hasOptions, KEY_PATTERN, useCreateCustomField, useUpdateCustomField } from "@/features/settings/fields/api";
import { tf } from "@/features/settings/fields/i18n";
import { moveItem } from "@/features/settings/pipelines/stages";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { CustomField, CustomFieldType, EntityType } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";

/** Ordered option list: add (Enter or button), move up/down, remove. */
function OptionsEditor({ value, onChange, error }: { value: string[]; onChange: (v: string[]) => void; error?: string }) {
  const [draft, setDraft] = useState("");
  const [duplicate, setDuplicate] = useState(false);

  function add() {
    const v = draft.trim();
    if (!v) return;
    if (value.some((o) => o.toLowerCase() === v.toLowerCase())) {
      setDuplicate(true);
      return;
    }
    onChange([...value, v]);
    setDraft("");
    setDuplicate(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  }

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">{tf.form.options}</legend>
      <p className="text-meta text-muted-foreground">{tf.form.optionsHint}</p>
      {value.length ? (
        <ol aria-label={tf.form.options} className="flex flex-col gap-1" data-testid="field-options">
          {value.map((o, i) => (
            <li key={o} className="flex items-center gap-2 rounded-md bg-surface-2 py-1 ps-2 pe-1 text-sm">
              <span className="w-5 text-meta text-muted-foreground tabular" aria-hidden>
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {o}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tf.form.optionUp(o)}
                disabled={i === 0}
                onClick={() => onChange(moveItem(value, i, i - 1))}
              >
                <ArrowUp aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tf.form.optionDown(o)}
                disabled={i === value.length - 1}
                onClick={() => onChange(moveItem(value, i, i + 1))}
              >
                <ArrowDown aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tf.form.optionRemove(o)}
                onClick={() => onChange(value.filter((x) => x !== o))}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{tf.form.noOptions}</p>
      )}
      <div className="flex gap-2">
        <Input
          aria-label={tf.form.newOption}
          placeholder={tf.form.newOption}
          value={draft}
          maxLength={200}
          onChange={(e) => {
            setDraft(e.target.value);
            setDuplicate(false);
          }}
          onKeyDown={onKeyDown}
          className="bidi-auto"
        />
        <Button type="button" variant="outline" onClick={add}>
          <Plus aria-hidden />
          {tf.form.addOption}
        </Button>
      </div>
      {duplicate ? (
        <p role="alert" className="text-meta text-bad">
          {tf.form.optionDuplicate}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

interface FieldFormProps {
  entity: EntityType;
  field: CustomField | null;
  nextOrder: number;
  onDone: () => void;
}

/** Create or edit one custom field definition (key and type are fixed after creation). */
export function FieldForm({ entity, field, nextOrder, onDone }: FieldFormProps) {
  const create = useCreateCustomField();
  const update = useUpdateCustomField();
  const [key, setKey] = useState(field?.key ?? "");
  const [label, setLabel] = useState(field?.label_ar ?? "");
  const [type, setType] = useState<CustomFieldType>(field?.type ?? "text");
  const [options, setOptions] = useState<string[]>(field?.options ?? []);
  const [required, setRequired] = useState(field?.is_required ?? false);
  const [order, setOrder] = useState(String(field?.order ?? nextOrder));
  const [tried, setTried] = useState(false);
  const pending = create.isPending || update.isPending;
  const serverError = create.error ?? update.error;

  const keyError = !field && !KEY_PATTERN.test(key) ? tf.form.keyInvalid : undefined;
  const labelError = !label.trim() ? tf.form.labelRequired : undefined;
  const optionsError = hasOptions(type) && options.length === 0 ? tf.form.optionsRequired : undefined;
  const orderError = /^-?\d{1,6}$/.test(order.trim()) ? undefined : tf.form.orderInvalid;
  const valid = !keyError && !labelError && !optionsError && !orderError;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!valid) return;
    const common = {
      label_ar: label.trim(),
      options: hasOptions(type) ? options : null,
      is_required: required,
      order: Number(order.trim()),
    };
    if (field) {
      update.mutate(
        { id: field.id, ...common },
        {
          onSuccess: () => {
            toast.success(tf.saved);
            onDone();
          },
        },
      );
    } else {
      create.mutate(
        { entity_type: entity, key, type, ...common },
        {
          onSuccess: () => {
            toast.success(tf.created);
            onDone();
          },
        },
      );
    }
  }

  const entityLabel = tf.entities[entity] ?? entity;
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="field-form">
      <DialogHeader>
        <DialogTitle>{field ? tf.editField(field.label_ar) : tf.newFieldFor(entityLabel)}</DialogTitle>
        <DialogDescription>{tf.description}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tf.form.label} required error={tried ? labelError : undefined}>
          {(id) => (
            <Input id={id} value={label} maxLength={200} autoFocus onChange={(e) => setLabel(e.target.value)} className="bidi-auto" />
          )}
        </Field>
        <Field
          label={tf.form.key}
          required={!field}
          hint={field ? tf.form.keyLocked : tf.form.keyHint}
          error={tried ? keyError : undefined}
        >
          {(id) => (
            <Input
              id={id}
              dir="ltr"
              value={key}
              disabled={Boolean(field)}
              spellCheck={false}
              autoComplete="off"
              maxLength={50}
              onChange={(e) => setKey(e.target.value.trim())}
              className="font-mono"
            />
          )}
        </Field>
        <Field label={tf.form.type} hint={field ? tf.form.typeLocked : undefined}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={type}
              disabled={Boolean(field)}
              onChange={(v) => {
                const t = FIELD_TYPES.find((x) => x === v);
                if (t) setType(t);
              }}
              options={FIELD_TYPES.map((t) => ({ value: t, label: tf.types[t] ?? t }))}
            />
          )}
        </Field>
        <Field label={tf.form.order} hint={tf.form.orderHint} error={tried ? orderError : undefined}>
          {(id) => (
            <Input id={id} type="number" inputMode="numeric" step={1} value={order} onChange={(e) => setOrder(e.target.value)} className="tabular" />
          )}
        </Field>
      </div>
      {hasOptions(type) ? <OptionsEditor value={options} onChange={setOptions} error={tried ? optionsError : undefined} /> : null}
      <label className="flex items-center justify-between gap-4 rounded-lg border p-3">
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{tf.form.required}</span>
          <span className="text-meta text-muted-foreground">{tf.form.requiredHint}</span>
        </span>
        <Switch checked={required} onCheckedChange={setRequired} />
      </label>
      {serverError ? (
        <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {errorMessage(serverError)}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? crm.common.saving : field ? crm.common.save : tf.form.create}
        </Button>
      </DialogFooter>
    </form>
  );
}
