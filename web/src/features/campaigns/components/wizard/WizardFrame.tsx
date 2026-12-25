import { ArrowLeft, ArrowRight, Check, Lock } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ct } from "@/features/campaigns/i18n";
import type { StepState } from "@/features/campaigns/model";
import { cn } from "@/lib/utils";

const w = ct.wizard;

/** Step rail at the start side (a scrolling row under 1024 px): current / complete / locked states. */
export function StepRail({ steps, current, onSelect }: { steps: StepState[]; current: number; onSelect: (n: number) => void }) {
  return (
    <nav aria-label={w.railLabel} className="min-w-0 lg:sticky lg:top-4 lg:self-start">
      <ol className="relative -mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
        {steps.map((s, i) => {
          const isCurrent = s.n === current;
          const state = isCurrent ? "current" : s.complete ? "complete" : s.unlocked ? "open" : "locked";
          return (
            <li key={s.n} className="shrink-0 lg:shrink">
              <button
                type="button"
                disabled={!s.unlocked}
                aria-current={isCurrent ? "step" : undefined}
                data-state={state}
                onClick={() => onSelect(s.n)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  isCurrent ? "bg-brand-soft text-foreground ring-2 ring-primary/40" : "hover:bg-surface-2",
                  !s.unlocked && "cursor-not-allowed opacity-60 hover:bg-transparent",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full border text-meta font-semibold tabular",
                    isCurrent && "border-primary bg-primary text-primary-foreground",
                    !isCurrent && s.complete && "border-ok bg-ok-soft text-ok",
                    !isCurrent && !s.complete && "bg-card text-muted-foreground",
                  )}
                >
                  {!isCurrent && s.complete ? <Check className="size-4" /> : !s.unlocked ? <Lock className="size-3.5" /> : s.n}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm font-medium whitespace-nowrap">{w.steps[i]}</span>
                  <span className="hidden text-meta text-muted-foreground lg:block">{ct.wizard.stepHints[i]}</span>
                </span>
                <span className="sr-only">
                  {isCurrent ? `، ${w.current}` : s.complete ? `، ${w.complete}` : !s.unlocked ? `، ${w.locked}` : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** One wizard step: heading, description, body and the back/next footer. */
export function StepFrame({
  n,
  title,
  description,
  children,
  onBack,
  next,
  testId,
}: {
  n: number;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  onBack?: () => void;
  /** Primary action at the end of the footer. */
  next?: ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} data-testid={testId} className="flex min-w-0 flex-col gap-4">
      <div>
        <p className="text-meta text-muted-foreground">{w.stepOf(n)}</p>
        <h2 id={titleId} className="text-section font-semibold">
          {title}
        </h2>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
      {onBack || next ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          {onBack ? (
            <Button type="button" variant="outline" onClick={onBack}>
              <ArrowRight aria-hidden />
              {w.back}
            </Button>
          ) : (
            <span />
          )}
          {next}
        </div>
      ) : null}
    </section>
  );
}

/** Primary "next" button with the reading-direction arrow. */
export function NextButton({ label = w.next, disabled, busy, onClick, testId }: { label?: string; disabled?: boolean; busy?: boolean; onClick: () => void; testId?: string }) {
  return (
    <Button type="button" onClick={onClick} disabled={disabled || busy} data-testid={testId}>
      {label}
      <ArrowLeft aria-hidden />
    </Button>
  );
}
