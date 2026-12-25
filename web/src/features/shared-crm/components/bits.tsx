// Small display pieces shared by the CRM screens: money, relative time, field rows, simple selects, chips.

import type { ReactNode } from "react";
import { useId } from "react";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatSar } from "@/features/shared-crm/format";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Amount in Saudi riyals with Western digits ("12,500 ر.س"). */
export function MoneySar({
  value,
  compact,
  className,
}: {
  value: number | null | undefined;
  compact?: boolean;
  className?: string;
}) {
  return <span className={cn("tabular whitespace-nowrap", className)}>{formatSar(value, { compact })}</span>;
}

/** "منذ 3 ساعات" with the full Riyadh date and time in the tooltip. */
export function RelativeTime({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className={cn("text-faint", className)}>—</span>;
  return (
    <time dateTime={value} title={formatDateTime(value)} className={cn("whitespace-nowrap", className)}>
      {formatRelative(value)}
    </time>
  );
}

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

/** Radix Select with an optional "none" entry (Radix forbids empty values, so null ↔ NONE). */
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
  /** When set, offers a "none" option that maps to null. */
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
    <Select
      value={value ?? (noneLabel ? NONE : undefined)}
      onValueChange={(v) => onChange(v === NONE ? null : v)}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        size={size}
        className={cn("w-full min-w-0", className)}
        data-testid={testId}
      >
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

/** Coloured dot + name for a tag (the tag colour is user data, so the text stays in the normal colour). */
export function TagChip({
  name,
  color,
  className,
  children,
}: {
  name: string;
  color?: string | null;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-48 items-center gap-1.5 rounded-sm border bg-surface-2 px-1.5 py-0.5 text-meta",
        className,
      )}
      dir="auto"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color || "var(--text-3)" }} />
      <span className="truncate">{name}</span>
      {children}
    </span>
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

/** Section card with a title row (title at the start, actions at the end). */
export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
  tone,
  testId,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  tone?: "warn" | "brand";
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-col rounded-xl border bg-card",
        tone === "warn" && "border-warn/40 bg-warn-soft",
        tone === "brand" && "border-brand/30 bg-brand-soft",
        className,
      )}
    >
      {title || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
          {title ? <h3 className="text-title font-semibold">{title}</h3> : <span />}
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}
