import { CalendarCheck, Eye, PencilLine } from "lucide-react";
import { useState } from "react";

import { TagInput } from "@/components/TagInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Toggle } from "@/components/ui/toggle";
import { Markdown } from "@/features/memory/components/Markdown";
import type { DocErrors, DocValues } from "@/features/memory/form-model";
import { tm } from "@/features/memory/i18n";
import { KIND_ORDER, riyadhToday } from "@/features/memory/model";
import { CompanyPicker } from "@/features/shared-wa/components/CompanyPicker";
import { Field, SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import { optionsOf } from "@/features/shared-wa/utils";

const PRIORITIES = [1, 2, 3, 4, 5].map((p) => ({ value: String(p), label: String(p) }));

interface DocFormProps {
  values: DocValues;
  onChange: (patch: Partial<DocValues>) => void;
  errors: DocErrors;
  isNew: boolean;
  readOnly: boolean;
}

/** Fields of a memory document; the body has a Markdown preview toggle. */
export function DocForm({ values, onChange, errors, isNew, readOnly }: DocFormProps) {
  const [preview, setPreview] = useState(readOnly);
  return (
    <div className="flex flex-col gap-4">
      <Field label={tm.title} error={errors.title} required>
        {(id) => (
          <Input
            id={id}
            value={values.title}
            onChange={(e) => onChange({ title: e.target.value })}
            disabled={readOnly}
            aria-invalid={Boolean(errors.title) || undefined}
            className="bidi-auto"
            data-testid="memory-title"
          />
        )}
      </Field>

      {isNew ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tm.kind} required>
            {(id) => (
              <SimpleSelect
                id={id}
                value={values.kind}
                onChange={(v) => onChange({ kind: v ?? "product" })}
                options={optionsOf(wa.memoryKind, [...KIND_ORDER])}
                testId="memory-kind"
              />
            )}
          </Field>
          {values.kind === "company_note" ? (
            <Field label={tm.companyLabel} error={errors.company} required>
              {(id) => <CompanyPicker id={id} value={values.company} onChange={(c) => onChange({ company: c })} />}
            </Field>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field label={tm.tags}>
          {(id) => (
            <TagInput
              id={id}
              value={values.tags}
              onChange={(tags) => onChange({ tags })}
              label={tm.tags}
              placeholder={tm.tagsPlaceholder}
              removeLabel={tm.removeTag}
              disabled={readOnly}
            />
          )}
        </Field>
        <Field label={tm.priorityLabel}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={String(values.priority)}
              onChange={(v) => onChange({ priority: Number(v ?? 3) })}
              options={PRIORITIES}
              disabled={readOnly}
              testId="memory-priority"
            />
          )}
        </Field>
      </div>
      <p className="-mt-2 text-meta text-muted-foreground">{tm.priorityHint}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tm.sourceUrl}>
          {(id) => (
            <Input
              id={id}
              type="url"
              dir="ltr"
              value={values.source_url}
              onChange={(e) => onChange({ source_url: e.target.value })}
              disabled={readOnly}
              spellCheck={false}
              placeholder="https://"
            />
          )}
        </Field>
        <Field label={tm.verifiedOnLabel}>
          {(id) => (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={id}
                type="date"
                dir="ltr"
                value={values.verified_on}
                onChange={(e) => onChange({ verified_on: e.target.value })}
                disabled={readOnly}
                className="w-40"
                data-testid="memory-verified-on"
              />
              {!readOnly ? (
                <Button type="button" size="sm" variant="outline" onClick={() => onChange({ verified_on: riyadhToday() })}>
                  <CalendarCheck aria-hidden />
                  {tm.verifiedToday}
                </Button>
              ) : null}
            </div>
          )}
        </Field>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <label htmlFor="memory-body" className="text-sm font-medium">
            {tm.body}
            <span className="text-bad" aria-hidden>
              *
            </span>
          </label>
          <Toggle
            size="sm"
            variant="outline"
            pressed={preview}
            onPressedChange={setPreview}
            aria-label={tm.preview}
            data-testid="memory-preview-toggle"
          >
            {preview ? <PencilLine aria-hidden /> : <Eye aria-hidden />}
            {preview ? tm.editText : tm.preview}
          </Toggle>
        </div>
        {preview ? (
          <div className="min-h-64 rounded-md border bg-surface p-4 text-body">
            {values.body_md.trim() ? <Markdown source={values.body_md} /> : <p className="text-muted-foreground">{tm.previewEmpty}</p>}
          </div>
        ) : (
          <Textarea
            id="memory-body"
            dir="auto"
            value={values.body_md}
            onChange={(e) => onChange({ body_md: e.target.value })}
            disabled={readOnly}
            aria-invalid={Boolean(errors.body_md) || undefined}
            className="max-h-[60vh] min-h-64 text-body leading-7"
            data-testid="memory-body"
          />
        )}
        {errors.body_md ? (
          <p role="alert" className="text-meta text-bad">
            {errors.body_md}
          </p>
        ) : (
          <p className="text-meta text-muted-foreground">{tm.bodyHint}</p>
        )}
      </div>
    </div>
  );
}
