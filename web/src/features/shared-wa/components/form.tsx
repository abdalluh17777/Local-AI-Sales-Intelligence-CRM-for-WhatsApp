// Small form and layout pieces for the screens (own copies so the CRM package and this one stay independent).

import { CircleSlash } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { wa } from "@/features/shared-wa/i18n";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Label above a control, optional hint and error. `children` receives the generated id. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
  required,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  required?: boolean;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={id}>
        {label}
        {required ? (
          <span className="text-bad" aria-hidden>
            *
          </span>
        ) : null}
      </Label>
      {children(id)}
      {hint ? <p className="text-meta text-muted-foreground">{hint}</p> : null}
      {error ? (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export const NONE = "__none";

export interface Option {
  value: string;
  label: string;
}

/** Radix Select with an optional "none"/"all" entry (Radix forbids empty values, so null ↔ NONE). */
export function SimpleSelect({
  value,
  onChange,
  options,
  placeholder,
  noneLabel,
  id,
  label,
  className,
  size = "default",
  disabled,
  testId,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  options: Option[];
  placeholder?: string;
  noneLabel?: string;
  id?: string;
  /** Accessible name when there is no <label for>. */
  label?: string;
  className?: string;
  size?: "sm" | "default";
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <Select value={value ?? (noneLabel ? NONE : "")} onValueChange={(v) => onChange(v === NONE ? null : v)} disabled={disabled}>
      <SelectTrigger id={id} aria-label={label} size={size} className={cn("w-full min-w-0", className)} data-testid={testId}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-72">
        {noneLabel ? <SelectItem value={NONE}>{noneLabel}</SelectItem> : null}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** "منذ 3 ساعات" with the full Riyadh date and time in the tooltip. */
export function RelativeTime({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className={cn("text-faint", className)}>—</span>;
  return (
    <time dateTime={value} title={formatDateTime(value)} className={cn("whitespace-nowrap tabular", className)}>
      {formatRelative(value)}
    </time>
  );
}

/** Card for an endpoint that is not built yet or failed (404/500): "التقرير غير متاح بعد". */
export function UnavailableCard({
  title = wa.common.reportUnavailable,
  hint = wa.common.reportUnavailableHint,
  className,
}: {
  title?: string;
  hint?: string;
  className?: string;
}) {
  return (
    <div role="status" data-testid="unavailable-card" className={cn("flex items-start gap-3 rounded-xl border border-dashed bg-card p-4", className)}>
      <CircleSlash className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
      <div>
        <p className="font-semibold text-foreground">{title}</p>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
    </div>
  );
}

/** Thin labelled value row for detail panels. */
export function InfoRow({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

/** Section card with a title row and optional actions at the end. */
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
  testId,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={title ? titleId : undefined}
      data-testid={testId}
      className={cn("flex min-w-0 flex-col rounded-xl border bg-card", className)}
    >
      {title || actions ? (
        <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
          <div className="min-w-0">
            {title ? (
              <h2 id={titleId} className="text-title font-semibold">
                {title}
              </h2>
            ) : null}
            {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className={cn("min-w-0 p-4", bodyClassName)}>{children}</div>
    </section>
  );
}
