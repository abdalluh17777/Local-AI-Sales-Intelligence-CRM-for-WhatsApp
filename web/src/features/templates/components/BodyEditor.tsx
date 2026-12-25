import { AlertTriangle, Braces, CircleCheck, CircleX, Link2, Loader2, Shuffle } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ValidateOut } from "@/features/shared-wa/types";
import { tt } from "@/features/templates/i18n";
import { asErrors, errorText, insertAt, VARIABLES, wrapCondition, wrapSpin, type TextEdit } from "@/features/templates/model";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const t = tt.body;

export interface ValidationState {
  data?: ValidateOut;
  isFetching: boolean;
  isError: boolean;
  /** The debounced body the result belongs to differs from the text on screen. */
  stale: boolean;
}

interface BodyEditorProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  purpose: string;
  validation: ValidationState;
  error?: string | null;
  disabled?: boolean;
}

/** Template body: variable chips and spin/condition helpers that insert at the cursor, live validation below. */
export function BodyEditor({ id, value, onChange, purpose, validation, error, disabled }: BodyEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);
  const pending = useRef<[number, number] | null>(null);

  // Put the cursor back where the inserted text ended once React has written the new value.
  useLayoutEffect(() => {
    const sel = pending.current;
    const el = ref.current;
    if (!sel || !el) return;
    pending.current = null;
    el.focus();
    el.setSelectionRange(sel[0], sel[1]);
  }, [value]);

  function apply(edit: (text: string, start: number, end: number) => TextEdit) {
    const el = ref.current;
    const start = el && focused.current ? el.selectionStart : value.length;
    const end = el && focused.current ? el.selectionEnd : value.length;
    const next = edit(value, start, end);
    pending.current = [next.selStart, next.selEnd];
    onChange(next.text);
  }

  const result = validation.data;
  const errors = asErrors(result?.errors);
  const variables = result?.variables ?? [];
  const showResult = Boolean(result) && value.trim().length > 0;
  const hasLink = showResult && Boolean(result?.has_link);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <p className="text-meta font-semibold text-muted-foreground" id={`${id}-vars`}>
          {t.variables}
          <span className="font-normal"> — {t.variablesHint}</span>
        </p>
        <div role="group" aria-labelledby={`${id}-vars`} className="flex flex-wrap gap-1.5" data-testid="variable-chips">
          {VARIABLES.map((v) => (
            <Tooltip key={v.token}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  disabled={disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => apply((text, s, e) => insertAt(text, s, e, v.token))}
                  aria-label={t.insert(v.label, v.token)}
                  className="inline-flex max-w-full min-w-0 items-center rounded-sm border bg-surface-2 px-2 py-0.5 font-mono text-meta text-foreground outline-none hover:border-brand/40 hover:bg-brand-soft focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <Ltr className="block truncate">{v.token}</Ltr>
                </button>
              </TooltipTrigger>
              <TooltipContent>{v.label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-meta font-semibold text-muted-foreground">{t.helpers}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => apply((text, s, e) => wrapCondition(text, s, e))}
            >
              <Braces aria-hidden />
              {t.condition}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.conditionHint}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => apply((text, s, e) => wrapSpin(text, s, e))}
            >
              <Shuffle aria-hidden />
              {t.spin}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t.spinHint}</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>
          {t.label}
          <span className="text-bad" aria-hidden>
            *
          </span>
        </Label>
        <Textarea
          ref={ref}
          id={id}
          dir="auto"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => {
            focused.current = true;
          }}
          placeholder={t.placeholder}
          aria-invalid={Boolean(error) || errors.length > 0 || undefined}
          aria-describedby={`${id}-status`}
          className="min-h-44 leading-7"
          data-testid="template-body"
        />
        {error ? (
          <p role="alert" className="text-meta text-bad">
            {error}
          </p>
        ) : null}
      </div>

      <div id={`${id}-status`} className="flex flex-col gap-2" data-testid="validation" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            {value.trim().length === 0 ? null : validation.isFetching || validation.stale ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {t.checking}
              </>
            ) : validation.isError && !result ? (
              <span>{t.validateUnavailable}</span>
            ) : showResult && errors.length === 0 ? (
              <span className="inline-flex items-center gap-1 text-ok">
                <CircleCheck className="size-3.5" aria-hidden />
                {t.valid}
              </span>
            ) : null}
          </span>
          <span className="tabular" data-testid="char-count">
            {t.chars(formatNumber(value.length))}
          </span>
        </div>

        {showResult && errors.length > 0 ? (
          <div className="rounded-lg border border-bad/30 bg-bad-soft p-3" data-testid="validation-errors">
            <p className="mb-1 flex items-center gap-1.5 text-meta font-semibold text-bad">
              <CircleX className="size-3.5" aria-hidden />
              {t.errors}
            </p>
            <ul className="flex flex-col gap-1 ps-5 text-sm text-foreground">
              {errors.map((e, i) => (
                <li key={i} className="list-disc" dir="auto">
                  {errorText(e)}
                  {e.line ? <span className="text-meta text-muted-foreground"> ({t.line(formatNumber(e.line))})</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {hasLink ? (
          <p
            className={cn(
              "flex items-start gap-1.5 rounded-lg p-2 text-meta",
              purpose === "opening" ? "bg-warn-soft text-warn" : "bg-surface-2 text-muted-foreground",
            )}
            data-testid="link-warning"
          >
            {purpose === "opening" ? (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : (
              <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            )}
            {purpose === "opening" ? t.linkOpening : t.linkOther}
          </p>
        ) : null}

        {showResult ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-meta text-muted-foreground">{t.detected}:</span>
            {variables.length ? (
              <ul className="flex flex-wrap gap-1" data-testid="detected-variables">
                {variables.map((v) => (
                  <li key={v} className="rounded-sm bg-surface-2 px-1.5 py-0.5 font-mono text-meta">
                    <Ltr>{v}</Ltr>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-meta text-faint">{t.noVariables}</span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
