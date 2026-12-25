import { useState, type FormEvent } from "react";
import { Link } from "react-router";

import { SavedChip } from "@/components/SavedChip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useCompanyCustomValues, useSaveCompanyCustomValues } from "@/features/companies/api";
import { companiesText } from "@/features/companies/i18n";
import { useCustomFields } from "@/features/shared-crm/api";
import { Field, Panel, SimpleSelect } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { CustomField } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const t = companiesText.page;

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: CustomField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const str = typeof value === "string" || typeof value === "number" ? String(value) : "";
  if (field.type === "bool")
    return (
      <div className="flex h-9 items-center">
        <Switch checked={value === true} onCheckedChange={(c) => onChange(c)} aria-label={field.label_ar} />
      </div>
    );
  if (field.type === "select")
    return (
      <SimpleSelect
        label={field.label_ar}
        value={str || null}
        onChange={(v) => onChange(v)}
        noneLabel="—"
        options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
      />
    );
  if (field.type === "multiselect") {
    const list = Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
    return (
      <div role="group" aria-label={field.label_ar} className="flex flex-wrap gap-1.5">
        {(field.options ?? []).map((o) => {
          const on = list.includes(o);
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? list.filter((x) => x !== o) : [...list, o])}
              className={cn(
                "h-8 rounded-sm border px-2.5 text-sm hover:bg-surface-2",
                on && "border-brand bg-brand-soft font-medium",
              )}
            >
              {o}
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <Input
      type={field.type === "number" ? "number" : field.type === "date" ? "date" : field.type === "url" ? "url" : "text"}
      value={str}
      onChange={(e) =>
        onChange(
          field.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value || null,
        )
      }
      aria-label={field.label_ar}
      className={field.type === "text" ? "bidi-auto" : undefined}
    />
  );
}

function Editor({
  companyId,
  fields,
  initial,
}: {
  companyId: string;
  fields: CustomField[];
  initial: Record<string, unknown>;
}) {
  const save = useSaveCompanyCustomValues(companyId);
  const [values, setValues] = useState<Record<string, unknown>>(initial);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const body: Record<string, unknown> = {};
    for (const f of fields) body[f.key] = values[f.key] ?? null;
    save.mutate(body, {
      onSuccess: () => {
        setDirty(false);
        setSaved(true);
      },
      onError: (err) => setError(errorMessage(err)),
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3"
      aria-label={t.customFields}
      data-testid="custom-fields-form"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <Field key={f.id} label={f.label_ar} required={f.is_required}>
            {() => (
              <FieldInput
                field={f}
                value={values[f.key]}
                onChange={(v) => {
                  setValues((old) => ({ ...old, [f.key]: v }));
                  setDirty(true);
                  setSaved(false);
                }}
              />
            )}
          </Field>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-3">
        <SavedChip visible={saved && !dirty} />
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          {save.isPending ? crm.common.saving : crm.common.save}
        </Button>
      </div>
    </form>
  );
}

/** Custom field values of a company (definitions from الإعدادات › الحقول المخصصة; PUT /custom-values). */
export function CustomFieldsEditor({ companyId }: { companyId: string }) {
  const defs = useCustomFields("company");
  const values = useCompanyCustomValues(companyId);
  const fields = [...(defs.data ?? [])].sort((a, b) => a.order - b.order);
  return (
    <Panel title={t.customFields}>
      {defs.isPending || values.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : !fields.length ? (
        <p className="text-sm text-muted-foreground">
          {t.customFieldsEmpty}{" "}
          <Link to="/settings/fields" className="text-brand hover:underline">
            {crm.common.open}
          </Link>
        </p>
      ) : (
        <Editor key={companyId} companyId={companyId} fields={fields} initial={values.data ?? {}} />
      )}
    </Panel>
  );
}
