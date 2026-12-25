// Small building blocks shared by the campaigns screens.

import { CircleCheck, CircleHelp, CircleX } from "lucide-react";
import type { ReactNode } from "react";

import { Ltr } from "@/components/Ltr";
import { ct } from "@/features/campaigns/i18n";
import { reasonText } from "@/features/campaigns/model";
import { preflightReasons } from "@/features/shared-wa/utils";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ChipOption {
  value: string;
  label: string;
  count?: number;
  /** A status dot/marker shown before the label (status is never colour alone: the label is always there). */
  marker?: ReactNode;
}

/** One-of-many filter chips (aria-pressed buttons) in a labelled group. */
export function FilterChips({
  label,
  options,
  value,
  onChange,
  className,
  testId,
}: {
  label: string;
  options: ChipOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  testId?: string;
}) {
  return (
    <div role="group" aria-label={label} data-testid={testId} className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value || "all"}
            type="button"
            aria-pressed={active}
            data-value={o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-sm border px-2.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "border-primary bg-brand-soft font-medium text-brand" : "bg-card text-muted-foreground hover:bg-surface-2 hover:text-foreground",
            )}
          >
            {o.marker}
            {o.label}
            {o.count !== undefined ? <span className="tabular text-meta">{formatNumber(o.count)}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Phone in LTR plus the WhatsApp check result (icon + accessible text, never colour alone). */
export function ChannelCell({ phone, waExists }: { phone: string | null | undefined; waExists: boolean | null | undefined }) {
  if (!phone) return <span className="text-faint">—</span>;
  const [Icon, tone, label] =
    waExists === true
      ? [CircleCheck, "text-ok", ct.audience.verified]
      : waExists === false
        ? [CircleX, "text-bad", ct.audience.notOnWa]
        : [CircleHelp, "text-warn", ct.audience.unverified];
  return (
    <span className="inline-flex items-center gap-1.5">
      <Ltr className="tabular">{phone}</Ltr>
      <span role="img" aria-label={label} title={label} data-wa={String(waExists ?? "unknown")} className={cn("inline-flex", tone)}>
        <Icon className="size-4" aria-hidden />
      </span>
    </span>
  );
}

const LEVEL_TONE: Record<string, string> = {
  red: "bg-bad-soft text-bad",
  yellow: "bg-warn-soft text-warn",
  green: "bg-ok-soft text-ok",
};

/**
 * Reasons of a recipient as chips coloured by their level (DESIGN.md: never colour alone, the text says it):
 * `held` (red, a suspected opt-out waits), `sent_during_reply` (yellow), pre-flight reasons.
 */
export function ReasonChips({ preflight, className }: { preflight: unknown; className?: string }) {
  const reasons = preflightReasons(preflight);
  if (!reasons.length) return <span className="text-faint">—</span>;
  return (
    <ul className={cn("flex max-w-72 flex-wrap gap-1", className)}>
      {reasons.map((r) => (
        <li
          key={r.code}
          data-reason={r.code}
          data-level={r.level ?? undefined}
          className={cn("rounded-sm px-1.5 py-0.5 text-meta font-medium whitespace-normal", LEVEL_TONE[r.level ?? ""] ?? "bg-surface-2 text-muted-foreground")}
        >
          {reasonText(r)}
        </li>
      ))}
    </ul>
  );
}

/** Reasons of a recipient's pre-flight as a short comma list (or a dash). */
export function ReasonsText({ preflight, className }: { preflight: unknown; className?: string }) {
  const reasons = preflightReasons(preflight);
  if (!reasons.length) return <span className="text-faint">—</span>;
  return <span className={cn("text-sm whitespace-normal", className)}>{reasons.map(reasonText).join("، ")}</span>;
}

/** Labelled number for summary strips. */
export function Stat({ label, value, hint, className, testId }: { label: string; value: ReactNode; hint?: ReactNode; className?: string; testId?: string }) {
  return (
    <div role="group" aria-label={label} data-testid={testId} className={cn("flex min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2", className)}>
      <span className="truncate text-meta text-muted-foreground">{label}</span>
      <span className="text-title font-semibold tabular" data-value>
        {value}
      </span>
      {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

/** Warn/bad/info notice card with an icon slot and actions. */
export function Notice({
  tone,
  icon,
  title,
  children,
  actions,
  className,
  testId,
}: {
  tone: "warn" | "bad" | "info" | "ok";
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  testId?: string;
}) {
  const tones = {
    warn: "border-warn/30 bg-warn-soft",
    bad: "border-bad/30 bg-bad-soft",
    info: "border-info/30 bg-info-soft",
    ok: "border-ok/30 bg-ok-soft",
  } as const;
  return (
    <div role={tone === "bad" || tone === "warn" ? "alert" : "status"} data-testid={testId} className={cn("flex flex-wrap items-start gap-3 rounded-xl border p-3", tones[tone], className)}>
      {icon ? <span className="mt-0.5 shrink-0">{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">{title}</p>
        {children ? <div className="text-sm text-muted-foreground">{children}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Inline error line with the API's Arabic message. */
export function InlineError({ error, className, testId }: { error: unknown; className?: string; testId?: string }) {
  if (!error) return null;
  return (
    <p role="alert" data-testid={testId} className={cn("rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad", className)}>
      {typeof error === "string" ? error : errorMessage(error)}
    </p>
  );
}
