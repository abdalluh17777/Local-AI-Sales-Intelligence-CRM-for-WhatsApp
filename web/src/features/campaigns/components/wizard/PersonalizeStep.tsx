import { Eye, Link2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useRecipients, useTemplatePreview, useUpdateCampaign } from "@/features/campaigns/api";
import { InlineError } from "@/features/campaigns/components/bits";
import { NextButton, StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { Panel } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { ApprovalMode, Campaign, PersonalizationMode, PreviewOut, Recipient } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const p = ct.personalize;
const MODES: PersonalizationMode[] = ["variables", "variables+ai_hook", "ai_full_draft"];
const APPROVALS: ApprovalMode[] = ["review_all", "review_flagged"];

interface PreviewItem {
  recipient: Recipient;
  result?: PreviewOut;
  error?: string;
}

function RadioCards<T extends string>({
  label,
  value,
  options,
  labels,
  hints,
  onChange,
  testId,
}: {
  label: string;
  value: T;
  options: T[];
  labels: Record<string, string>;
  hints: Record<string, string>;
  onChange: (v: T) => void;
  testId?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} data-testid={testId} className="grid gap-2 md:grid-cols-3">
      {options.map((o) => {
        const on = o === value;
        return (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={on}
            data-value={o}
            onClick={() => onChange(o)}
            className={cn(
              "flex flex-col gap-1 rounded-lg border p-3 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-primary bg-brand-soft" : "bg-card hover:bg-surface-2",
            )}
          >
            <span className="text-sm font-semibold">{labels[o] ?? o}</span>
            <span className="text-meta text-muted-foreground">{hints[o]}</span>
          </button>
        );
      })}
    </div>
  );
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Step 3: personalization and approval modes, preview on 5 random included recipients. */
export function PersonalizeStep({ campaign, onBack, onNext }: { campaign: Campaign; onBack: () => void; onNext: () => void }) {
  const [mode, setMode] = useState<PersonalizationMode>((campaign.personalization_mode as PersonalizationMode) || "variables");
  const [approval, setApproval] = useState<ApprovalMode>((campaign.approval_mode as ApprovalMode) || "review_all");
  const update = useUpdateCampaign(campaign.id);
  const pool = useRecipients(campaign.id, { status: ["pending", "approved"], page: 1, page_size: 200 });
  const preview = useTemplatePreview();
  const [items, setItems] = useState<PreviewItem[] | null>(null);
  const [previewing, setPreviewing] = useState(false);

  async function runPreview() {
    const tid = campaign.template_id;
    const all = pool.data?.items ?? [];
    if (!tid || !all.length) {
      setItems([]);
      return;
    }
    setPreviewing(true);
    const picked = shuffle(all).slice(0, 5);
    const results = await Promise.all(
      picked.map(async (r): Promise<PreviewItem> => {
        try {
          const result = await preview.mutateAsync({
            tid,
            company_id: r.company_id ?? "",
            contact_id: r.contact_id,
            seed: r.id,
          });
          return { recipient: r, result };
        } catch (err) {
          return { recipient: r, error: errorMessage(err) };
        }
      }),
    );
    setItems(results);
    setPreviewing(false);
  }

  async function save() {
    try {
      if (mode !== campaign.personalization_mode || approval !== campaign.approval_mode) {
        await update.mutateAsync({ personalization_mode: mode, approval_mode: approval });
      }
      onNext();
    } catch {
      /* update.error below */
    }
  }

  return (
    <StepFrame
      n={3}
      title={p.title}
      description={p.description}
      testId="step-personalize"
      onBack={onBack}
      next={<NextButton label={ct.wizard.saveNext} busy={update.isPending} onClick={() => void save()} testId="wizard-next" />}
    >
      <Panel title={p.mode}>
        <RadioCards label={p.mode} value={mode} options={MODES} labels={wa.personalization} hints={p.modeHints} onChange={setMode} testId="personalization-mode" />
      </Panel>
      <Panel title={p.approval}>
        <RadioCards label={p.approval} value={approval} options={APPROVALS} labels={wa.approval} hints={p.approvalHints} onChange={setApproval} testId="approval-mode" />
      </Panel>
      <Panel
        title={p.previewTitle}
        description={p.previewHint}
        testId="preview-panel"
        actions={
          <Button type="button" variant="outline" onClick={() => void runPreview()} disabled={previewing || pool.isPending || !campaign.template_id}>
            <Eye aria-hidden />
            {previewing ? p.previewing : items ? p.previewAgain : p.preview}
          </Button>
        }
      >
        {previewing ? (
          <div className="flex flex-col gap-2" aria-busy>
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : items === null ? null : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{p.noRecipients}</p>
        ) : (
          <ol className="flex flex-col gap-3" aria-label={p.previewTitle}>
            {items.map((it) => (
              <li key={it.recipient.id} data-testid="preview-item" className="flex flex-col gap-1.5 rounded-lg border p-3">
                <p className="text-sm font-semibold" dir="auto">
                  {it.recipient.company_name}
                  {it.recipient.contact_name ? <span className="font-normal text-muted-foreground"> — {it.recipient.contact_name}</span> : null}
                </p>
                {it.error ? (
                  <InlineError error={it.error} />
                ) : it.result?.text ? (
                  <p dir="auto" className="rounded-md bg-surface-2 p-2 text-sm leading-relaxed whitespace-pre-wrap">
                    {it.result.text}
                  </p>
                ) : (
                  <p className="text-sm text-bad">{p.noText}</p>
                )}
                {it.result ? (
                  <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                    <span className="tabular">{p.chars(it.result.length)}</span>
                    {it.result.has_link ? (
                      <span className="inline-flex items-center gap-1 text-warn">
                        <Link2 className="size-3.5" aria-hidden />
                        {p.hasLink}
                      </span>
                    ) : null}
                    {it.result.missing_variables.length ? (
                      <span className="flex flex-wrap items-center gap-1 text-bad" data-testid="missing-variables">
                        {p.missing}:
                        {it.result.missing_variables.map((v) => (
                          <bdi key={v} dir="ltr" className="rounded-sm bg-bad-soft px-1">
                            {v}
                          </bdi>
                        ))}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        )}
        {pool.data && !previewing && items === null ? (
          <p className="text-meta text-muted-foreground tabular">{p.poolCount(formatNumber(pool.data.total))}</p>
        ) : null}
      </Panel>
      <InlineError error={update.error} />
    </StepFrame>
  );
}
