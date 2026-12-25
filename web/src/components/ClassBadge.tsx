import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

// Audit classes in neutral tones of decreasing weight (DESIGN.md 5: not the semantic status colours).
const STYLES: Record<string, string> = {
  A1: "border-transparent bg-foreground text-background",
  A2: "border-transparent bg-foreground/70 text-background",
  B: "border-input bg-surface-2 text-foreground font-semibold",
  C: "border-border bg-surface-2 text-muted-foreground",
  E: "border-dashed border-input bg-transparent text-muted-foreground",
  X: "border-border bg-transparent text-faint line-through",
};

interface ClassBadgeProps {
  value: string | null | undefined;
  className?: string;
}

/** Fixed-width class badge (A1 A2 B C E X) with the class meaning in a tooltip when it is known. */
export function ClassBadge({ value, className }: ClassBadgeProps) {
  if (!value) return <span className="inline-block w-9 text-center text-faint">—</span>;
  const code = value.toUpperCase();
  const hint = ar.classes.hints[code];
  const badge = (
    <span
      dir="ltr"
      aria-label={hint ? `${ar.classes.label(code)}: ${hint}` : ar.classes.label(code)}
      className={cn(
        "inline-flex h-6 w-9 shrink-0 items-center justify-center rounded-sm border text-meta font-semibold tabular",
        STYLES[code] ?? STYLES.C,
        className,
      )}
    >
      {code}
    </span>
  );
  if (!hint) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}
