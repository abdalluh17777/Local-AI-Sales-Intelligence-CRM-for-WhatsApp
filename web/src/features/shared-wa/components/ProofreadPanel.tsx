import { Check, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { AiCard, FlagChips } from "@/features/shared-wa/components/AiCard";
import { wa } from "@/features/shared-wa/i18n";
import type { ProofreadOutput } from "@/features/shared-wa/types";
import { cn } from "@/lib/utils";

/** Inline diff of a proofread result: insertions green-soft, deletions red-soft struck through (DESIGN.md 5). */
export function DiffText({ diff, className }: { diff: NonNullable<ProofreadOutput["diff"]>; className?: string }) {
  return (
    <p dir="auto" className={cn("leading-7 whitespace-pre-wrap", className)} data-testid="proofread-diff">
      {diff.map((part, i) => {
        if (part.op === "equal") return <span key={i}>{part.from}</span>;
        return (
          <span key={i}>
            {part.from ? (
              <del className="rounded-xs bg-bad-soft text-bad decoration-bad/70">{part.from}</del>
            ) : null}
            {part.to ? <ins className="rounded-xs bg-ok-soft text-ok no-underline">{part.to}</ins> : null}
          </span>
        );
      })}
    </p>
  );
}

interface ProofreadPanelProps {
  original: string;
  output: ProofreadOutput;
  latencyMs?: number | null;
  onAccept: (text: string) => void;
  onDismiss: () => void;
  className?: string;
}

/** Proofread result card: diff, list of changes with reasons, tone notes, accept/dismiss. */
export function ProofreadPanel({ original, output, latencyMs, onAccept, onDismiss, className }: ProofreadPanelProps) {
  const corrected = output.corrected_text ?? original;
  const changed = output.changed ?? corrected !== original;
  const lost = output.flags?.includes("placeholders_lost");
  const diff = output.diff?.length ? output.diff : [{ op: "equal", from: original, to: original }];
  return (
    <AiCard
      title={wa.proofread.title}
      meta={latencyMs ? wa.common.latency(latencyMs) : undefined}
      className={className}
      testId="proofread-panel"
      actions={
        <>
          {changed ? (
            <Button size="sm" onClick={() => onAccept(corrected)}>
              <Check aria-hidden />
              {wa.proofread.acceptAll}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            <X aria-hidden />
            {wa.proofread.dismiss}
          </Button>
        </>
      }
    >
      {lost ? <p className="mb-2 text-meta text-warn">{wa.proofread.placeholdersLost}</p> : null}
      {changed ? <DiffText diff={diff} /> : <p className="text-muted-foreground">{wa.proofread.noChanges}</p>}
      {output.changes?.length ? (
        <div className="mt-2">
          <p className="text-meta font-semibold text-muted-foreground">{wa.proofread.changes}</p>
          <ul className="mt-1 flex flex-col gap-1" data-testid="proofread-changes">
            {output.changes.map((c, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-1 text-meta">
                <del className="rounded-xs bg-bad-soft px-1 text-bad" dir="auto">
                  {c.from}
                </del>
                <span aria-hidden>←</span>
                <ins className="rounded-xs bg-ok-soft px-1 text-ok no-underline" dir="auto">
                  {c.to}
                </ins>
                {c.reason ? <span className="text-muted-foreground">({c.reason})</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {output.tone_flags?.length ? (
        <div className="mt-2">
          <p className="text-meta font-semibold text-muted-foreground">{wa.proofread.toneFlags}</p>
          <FlagChips flags={output.tone_flags} className="mt-1" />
        </div>
      ) : null}
    </AiCard>
  );
}
