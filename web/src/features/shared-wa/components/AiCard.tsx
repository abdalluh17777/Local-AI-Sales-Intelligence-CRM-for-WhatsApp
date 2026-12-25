import { Pencil, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { flagLabel, wa } from "@/features/shared-wa/i18n";
import type { AiGate } from "@/features/shared-wa/useAiGate";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

interface AiCardProps {
  title: ReactNode;
  /** Small text next to the title (e.g. a score or a time). */
  meta?: ReactNode;
  children?: ReactNode;
  /** Buttons (استخدام / تعديل / رفض). */
  actions?: ReactNode;
  className?: string;
  testId?: string;
}

/** AI card (DESIGN.md 5): spark icon, accent-soft surface, title, body, explicit actions. Nothing applies itself. */
export function AiCard({ title, meta, children, actions, className, testId }: AiCardProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-testid={testId}
      data-ai-card
      className={cn("flex flex-col gap-2 rounded-xl border border-brand/20 bg-brand-soft p-3", className)}
    >
      <header className="flex items-start gap-2">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-sm font-semibold text-foreground">
          {title}
          <span className="sr-only"> — {wa.ai.badge}</span>
        </h3>
        {meta ? <span className="shrink-0 text-meta text-muted-foreground">{meta}</span> : null}
      </header>
      {children ? <div className="min-w-0 text-sm text-foreground">{children}</div> : null}
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </section>
  );
}

/** "الذكاء الاصطناعي غير متاح الآن" with the API's reason and a retry (DESIGN.md 8). */
export function AiUnavailable({ error, onRetry, className }: { error?: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div role="status" className={cn("flex items-start gap-2 rounded-xl border border-dashed bg-surface-2 p-3 text-sm", className)}>
      <Sparkles className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">{wa.ai.unavailable}</p>
        {error ? <p className="text-meta text-muted-foreground">{errorMessage(error)}</p> : null}
      </div>
      {onRetry ? (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {wa.ai.retry}
        </Button>
      ) : null}
    </div>
  );
}

/** Why «استخدم» is not available (offer policy, aiPolicy.ts): a blocked text, or one that must be edited first. */
export function AiGateNotice({ gate, className, editMessage }: { gate: Pick<AiGate, "blocked" | "gated" | "editing" | "edited">; className?: string; editMessage?: string }) {
  if (gate.blocked)
    return (
      <p role="note" data-testid="ai-blocked" className={cn("flex items-start gap-1.5 rounded-md bg-bad-soft px-2 py-1.5 text-meta text-bad", className)}>
        <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {wa.ai.blocked}
      </p>
    );
  if (gate.gated && !(gate.editing && gate.edited))
    return (
      <p role="note" data-testid="ai-edit-first" className={cn("flex items-start gap-1.5 rounded-md bg-warn-soft px-2 py-1.5 text-meta text-foreground", className)}>
        <Pencil className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
        {editMessage ?? wa.ai.editFirst}
      </p>
    );
  return null;
}

/** Model flags (too_long, link, forbidden:…) as small neutral chips. */
export function FlagChips({ flags, className }: { flags?: string[] | null; className?: string }) {
  if (!flags?.length) return null;
  return (
    <ul aria-label={wa.ai.flags} className={cn("flex flex-wrap gap-1", className)}>
      {flags.map((f) => (
        <li key={f} className="rounded-sm bg-warn-soft px-1.5 py-0.5 text-meta text-warn" dir="auto" title={f}>
          {flagLabel(f)}
        </li>
      ))}
    </ul>
  );
}
