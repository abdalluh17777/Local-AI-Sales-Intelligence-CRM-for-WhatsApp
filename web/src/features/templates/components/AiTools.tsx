import { Check, CopyPlus, FileInput, Loader2, Pencil, Sparkles, SpellCheck, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { offerable } from "@/features/shared-wa/aiPolicy";
import { useProofread } from "@/features/shared-wa/api";
import { AiCard, AiGateNotice, AiUnavailable, FlagChips } from "@/features/shared-wa/components/AiCard";
import { ProofreadPanel } from "@/features/shared-wa/components/ProofreadPanel";
import { wa } from "@/features/shared-wa/i18n";
import type { ProofreadOutput, Template } from "@/features/shared-wa/types";
import { useAiGate } from "@/features/shared-wa/useAiGate";
import { useAddVariant, useGenerateVariants } from "@/features/templates/api";
import { tt } from "@/features/templates/i18n";
import { aiVariantsOf, type AiVariant } from "@/features/templates/model";

const t = tt.ai;

interface AiToolsProps {
  body: string;
  onBodyChange: (body: string) => void;
  purpose: string;
  /** Raw Jinja tokens of the body (from validation) that the proofreader must keep byte-for-byte. */
  placeholders: string[];
  /** The saved template (null while new). */
  template: Template | null;
  /** The body on screen equals the saved body (the AI can work from template_id). */
  bodySaved: boolean;
}

/** One proposed variant. Offer policy (aiPolicy.ts): a soft flag keeps both actions disabled until the text is
 *  edited («تعديل»); the edited text is what gets added or used. */
function VariantCard({
  p,
  index,
  latencyMs,
  template,
  onBodyChange,
}: {
  p: AiVariant;
  index: number;
  latencyMs?: number | null;
  template: Template | null;
  onBodyChange: (body: string) => void;
}) {
  const addVariant = useAddVariant();
  const gate = useAiGate(p.body ?? "", p.flags);
  const [added, setAdded] = useState(false);
  const [used, setUsed] = useState(false);
  const usable = gate.editing ? gate.canUseEdited : gate.canUseOriginal;
  const text = gate.editing ? gate.text : (p.body ?? "");
  return (
    <AiCard
      title={t.generatedTitle(p.label ?? String(index + 1))}
      meta={index === 0 && latencyMs ? wa.common.latency(latencyMs) : undefined}
      testId="ai-variant"
      actions={
        <>
          <Button
            size="sm"
            disabled={!template || added || addVariant.isPending || !usable}
            title={template ? undefined : t.saveFirst}
            onClick={() => {
              if (!template || !text.trim()) return;
              addVariant.mutate(
                { templateId: template.id, body: { body: text, weight: 1 } },
                {
                  onSuccess: () => {
                    setAdded(true);
                    toast.success(tt.variants.added);
                  },
                },
              );
            }}
          >
            {added ? <Check aria-hidden /> : <CopyPlus aria-hidden />}
            {added ? t.addedAsVariant : t.addAsVariant}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={used || !usable}
            onClick={() => {
              if (!text.trim()) return;
              onBodyChange(text);
              setUsed(true);
            }}
          >
            {used ? <Check aria-hidden /> : <FileInput aria-hidden />}
            {used ? t.usedAsBody : t.useAsBody}
          </Button>
          {gate.gated && !gate.editing ? (
            <Button size="sm" variant="ghost" onClick={gate.startEdit}>
              <Pencil aria-hidden />
              {t.edit}
            </Button>
          ) : null}
        </>
      }
    >
      {gate.editing ? (
        <textarea
          value={gate.text}
          onChange={(e) => gate.setText(e.target.value)}
          dir="auto"
          rows={5}
          aria-label={t.edit}
          className="w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-sm leading-7 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : (
        <p dir="auto" className="leading-7 whitespace-pre-wrap" data-testid="ai-variant-body">
          {p.body}
        </p>
      )}
      {p.note ? (
        <p className="mt-1 text-meta text-muted-foreground" dir="auto">
          {p.note}
        </p>
      ) : null}
      {p.lost_placeholders?.length ? (
        <p className="mt-1 text-meta text-warn">
          {t.lostPlaceholders}:{" "}
          {p.lost_placeholders.map((x) => (
            <Ltr key={x} className="font-mono">
              {x}{" "}
            </Ltr>
          ))}
        </p>
      ) : null}
      <FlagChips flags={p.flags} className="mt-1" />
      <AiGateNotice gate={gate} className="mt-1.5" />
    </AiCard>
  );
}

/** «تدقيق لغوي» (diff to accept) and «توليد نسخ بديلة» (three AI cards). Nothing is applied without a click. */
export function AiTools({ body, onBodyChange, purpose, placeholders, template, bodySaved }: AiToolsProps) {
  const proofread = useProofread();
  const generate = useGenerateVariants();
  const empty = body.trim().length === 0;

  function runProofread() {
    proofread.mutate({ text: body, placeholders, purpose });
  }

  function runGenerate() {
    generate.mutate(template && bodySaved ? { template_id: template.id, purpose } : { body, purpose });
  }

  const proofOutput = proofread.data?.output as ProofreadOutput | undefined;
  const proofSource = proofread.variables?.text ?? body;
  const all = aiVariantsOf(generate.data);
  // Hard-flagged variants (a broken placeholder, a forbidden phrase…) are never offered (offer policy).
  const proposals = all.filter((p) => offerable(p.flags));
  const held = all.length - proposals.length;

  return (
    <div className="flex flex-col gap-3" data-testid="ai-tools">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={empty || proofread.isPending} onClick={runProofread}>
          {proofread.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <SpellCheck aria-hidden />}
          {proofread.isPending ? wa.proofread.running : wa.proofread.button}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={empty || generate.isPending} onClick={runGenerate}>
          {generate.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
          {generate.isPending ? t.generating : t.generate}
        </Button>
        {empty ? <span className="text-meta text-muted-foreground">{t.emptyBody}</span> : null}
      </div>

      {proofread.isError ? <AiUnavailable error={proofread.error} onRetry={runProofread} /> : null}
      {proofOutput ? (
        <ProofreadPanel
          original={proofSource}
          output={proofOutput}
          latencyMs={proofread.data?.job.latency_ms}
          onAccept={(text) => {
            onBodyChange(text);
            proofread.reset();
            toast.success(wa.ai.accepted);
          }}
          onDismiss={() => proofread.reset()}
        />
      ) : null}

      {generate.isError ? <AiUnavailable error={generate.error} onRetry={runGenerate} /> : null}
      {generate.isPending ? (
        <div className="grid gap-3" aria-busy aria-label={t.generating}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-2 rounded-xl border border-brand/20 bg-brand-soft p-3">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          ))}
        </div>
      ) : null}
      {generate.isSuccess ? (
        proposals.length || held ? (
          <div className="flex flex-col gap-3" data-testid="ai-variants">
            {proposals.map((p, i) => (
              <VariantCard
                key={`${generate.data.job.id}-${p.label ?? i}`}
                p={p}
                index={i}
                latencyMs={generate.data.job.latency_ms}
                template={template}
                onBodyChange={onBodyChange}
              />
            ))}
            {held ? (
              <p role="note" className="text-meta text-muted-foreground" data-testid="ai-variants-held">
                {wa.ai.heldCount(held)}
              </p>
            ) : null}
            {!template ? <p className="text-meta text-muted-foreground">{t.saveFirst}</p> : null}
            <div>
              <Button size="sm" variant="ghost" onClick={() => generate.reset()}>
                <X aria-hidden />
                {t.dismiss}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t.none}</p>
        )
      ) : null}
    </div>
  );
}
