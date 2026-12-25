import { FileText, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { usePatchVariantWeight, useTemplateDetail, useUpdateCampaign } from "@/features/campaigns/api";
import { InlineError } from "@/features/campaigns/components/bits";
import { NextButton, StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { useTemplateOptions } from "@/features/shared-wa/api";
import { Panel } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Campaign, Template, Variant } from "@/features/shared-wa/types";
import { formatNumber, formatPercent } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const tt = ct.template;

/** Step 2: template with body preview and variant weights (PATCH /api/templates/{tid}/variants/{vid}). */
export function TemplateStep({ campaign, onBack, onNext }: { campaign: Campaign; onBack: () => void; onNext: () => void }) {
  const options = useTemplateOptions("opening,followup,value");
  const [selected, setSelected] = useState<string | null>(campaign.template_id);
  const detail = useTemplateDetail(selected);
  const update = useUpdateCampaign(campaign.id);
  const showSkeleton = useDelayedFlag(options.isPending);
  const templates = options.data ?? [];
  const current: Template | undefined = detail.data ?? templates.find((x) => x.id === selected);

  async function save() {
    if (!selected) return;
    try {
      if (selected !== campaign.template_id) await update.mutateAsync({ template_id: selected });
      onNext();
    } catch {
      /* shown below from update.error */
    }
  }

  return (
    <StepFrame
      n={2}
      title={tt.title}
      description={tt.description}
      testId="step-template"
      onBack={onBack}
      next={<NextButton label={ct.wizard.saveNext} disabled={!selected} busy={update.isPending} onClick={() => void save()} testId="wizard-next" />}
    >
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel title={tt.choose}>
          {options.isPending ? (
            showSkeleton ? (
              <div className="flex flex-col gap-2">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : null
          ) : options.isError ? (
            <InlineError error={options.error} />
          ) : templates.length === 0 ? (
            <EmptyState
              compact
              icon={FileText}
              title={tt.none}
              description={tt.noneHint}
              action={
                <Button asChild variant="outline">
                  <Link to="/templates">{tt.openTemplates}</Link>
                </Button>
              }
            />
          ) : (
            <div role="radiogroup" aria-label={tt.choose} className="flex flex-col gap-2">
              {templates.map((tpl) => {
                const on = tpl.id === selected;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setSelected(tpl.id)}
                    className={cn(
                      "flex flex-col gap-1 rounded-lg border p-3 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "border-primary bg-brand-soft" : "bg-card hover:bg-surface-2",
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-semibold" dir="auto">
                        {tpl.name}
                      </span>
                      <span className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta text-muted-foreground">{labelOf(wa.purpose, tpl.purpose)}</span>
                    </span>
                    <span className="flex flex-wrap gap-x-3 text-meta text-muted-foreground">
                      <span className="tabular">{tt.sent(formatNumber(tpl.sent_count))}</span>
                      {tpl.reply_rate != null ? <span className="tabular">{tt.replyRate(formatPercent(tpl.reply_rate))}</span> : null}
                      {tpl.requires_ai_hook ? (
                        <span className="inline-flex items-center gap-1 text-brand">
                          <Sparkles className="size-3.5" aria-hidden />
                          {tt.aiHook}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </Panel>

        {current ? (
          <div className="flex min-w-0 flex-col gap-4">
            <Panel title={tt.preview}>
              <p dir="auto" className="rounded-lg bg-surface-2 p-3 text-body leading-relaxed whitespace-pre-wrap" data-testid="template-body">
                {current.body}
              </p>
            </Panel>
            <Panel title={tt.variants} testId="variants">
              {current.variants.length ? (
                <ul className="flex flex-col gap-3">
                  {current.variants.map((v) => (
                    <VariantRow key={`${v.id}:${v.weight}`} templateId={current.id} variant={v} total={current.variants.reduce((s, x) => s + Math.max(0, x.weight), 0)} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">{tt.noVariants}</p>
              )}
            </Panel>
          </div>
        ) : (
          <Panel>
            <p className="text-sm text-muted-foreground">{tt.pick}</p>
          </Panel>
        )}
      </div>
      <InlineError error={update.error} />
    </StepFrame>
  );
}

function VariantRow({ templateId, variant, total }: { templateId: string; variant: Variant; total: number }) {
  const patch = usePatchVariantWeight();
  const [weight, setWeight] = useState(String(variant.weight));
  const parsed = Number(weight);
  const valid = weight !== "" && Number.isInteger(parsed) && parsed >= 0 && parsed <= 100;
  const dirty = valid && parsed !== variant.weight;
  const share = total > 0 ? variant.weight / total : 0;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3" data-variant={variant.label}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">
          <bdi dir="ltr">{variant.label}</bdi>
        </span>
        <span className="text-meta text-muted-foreground tabular">{tt.share(formatPercent(share))}</span>
      </div>
      <p dir="auto" className="text-sm whitespace-pre-wrap text-muted-foreground">
        {variant.body}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-meta text-muted-foreground">
          {tt.weight}
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            aria-label={tt.weightOf(variant.label)}
            aria-invalid={!valid || undefined}
            className="h-8 w-24 tabular"
          />
        </label>
        {dirty ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={patch.isPending}
            onClick={() =>
              patch.mutate({ tid: templateId, vid: variant.id, weight: parsed }, { onSuccess: () => toast.success(tt.weightSaved) })
            }
          >
            {tt.saveWeight}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
