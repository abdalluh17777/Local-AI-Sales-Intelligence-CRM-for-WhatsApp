import { AlertTriangle, Eye, Link2, Loader2, Shuffle } from "lucide-react";
import { useId, useState } from "react";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { CompanyPicker, ContactSelect, type PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import { Panel, SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { PreviewIn, Template } from "@/features/shared-wa/types";
import { useTemplatePreview } from "@/features/templates/api";
import { tt } from "@/features/templates/i18n";
import { asErrors, errorText } from "@/features/templates/model";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { useDebouncedValue, useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const t = tt.preview;

interface PreviewPanelProps {
  /** The saved template (null for a new, unsaved one). */
  template: Template | null;
  /** The body on screen (may be unsaved). */
  body: string;
  purpose: string;
  className?: string;
}

/** Live preview of the current body on a real company: picker, contact, seed and variant (DESIGN.md 4.8). */
export function PreviewPanel({ template, body, purpose, className }: PreviewPanelProps) {
  return (
    <Panel title={t.title} description={template ? t.description : undefined} className={className} testId="preview-panel">
      {template ? (
        <PreviewBody template={template} body={body} purpose={purpose} />
      ) : (
        <p className="flex items-start gap-2 rounded-lg bg-surface-2 p-3 text-sm text-muted-foreground" data-testid="preview-save-first">
          <Eye className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t.saveFirst}
        </p>
      )}
    </Panel>
  );
}

function PreviewBody({ template, body, purpose }: { template: Template; body: string; purpose: string }) {
  const seedId = useId();
  const contactId = useId();
  const variantId = useId();
  const [company, setCompany] = useState<PickedCompany | null>(null);
  const [contact, setContact] = useState<string | null>(null);
  const [seed, setSeed] = useState("1");
  const [variant, setVariant] = useState<string | null>(null);
  const text = useDebouncedValue(body, 400);
  const variants = template.variants;
  const chosenVariant = variant && variants.some((v) => v.id === variant) ? variant : null;

  const params: PreviewIn | null = company
    ? {
        company_id: company.id,
        contact_id: contact,
        seed: Number(seed) || 0,
        variant_id: chosenVariant,
        body: chosenVariant ? undefined : text,
      }
    : null;
  const preview = useTemplatePreview(template.id, params);
  const showSkeleton = useDelayedFlag(preview.isPending && Boolean(params));
  const out = preview.data;
  const errors = asErrors(out?.errors);

  return (
    <div className="flex flex-col gap-3">
      <CompanyPicker
        value={company}
        onChange={(c) => {
          setCompany(c);
          setContact(null);
        }}
        testId="preview-company"
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={contactId}>{wa.picker.contact}</Label>
          <ContactSelect id={contactId} companyId={company?.id} value={contact} onChange={setContact} testId="preview-contact" />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={seedId}>{t.seed}</Label>
          <div className="flex items-center gap-1">
            <Input
              id={seedId}
              type="number"
              inputMode="numeric"
              min={0}
              dir="ltr"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
              className="tabular"
              title={t.seedHint}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t.reseed}
              title={t.reseed}
              onClick={() => setSeed(String((Number(seed) || 0) + 1))}
            >
              <Shuffle aria-hidden />
            </Button>
          </div>
        </div>
      </div>
      {variants.length ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={variantId}>{t.variant}</Label>
          <SimpleSelect
            id={variantId}
            value={chosenVariant}
            onChange={setVariant}
            noneLabel={t.mainBody}
            options={variants.map((v) => ({ value: v.id, label: t.variantOption(v.label) }))}
            testId="preview-variant"
          />
        </div>
      ) : null}

      {!company ? (
        <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{t.pickCompany}</p>
      ) : preview.isError && !out ? (
        <p role="alert" className="rounded-lg border border-bad/30 bg-bad-soft p-3 text-sm text-bad">
          {t.failed}: {errorMessage(preview.error)}
        </p>
      ) : !out ? (
        showSkeleton ? (
          <div className="flex flex-col gap-2" aria-busy>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : null
      ) : (
        <div className={cn("flex flex-col gap-2 transition-opacity", preview.isFetching && "opacity-70")} data-testid="preview-result">
          {preview.isFetching ? (
            <span className="inline-flex items-center gap-1 text-meta text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              {t.rendering}
            </span>
          ) : null}
          {out.text ? (
            <div
              dir="auto"
              className="ms-auto max-w-[92%] rounded-xl rounded-ee-sm border border-brand/20 bg-brand-soft px-3 py-2 text-body leading-7 whitespace-pre-wrap text-foreground"
              data-testid="preview-text"
            >
              {out.text}
            </div>
          ) : (
            <p className="rounded-lg bg-surface-2 p-3 text-sm text-muted-foreground" data-testid="preview-no-text">
              {t.noText}
            </p>
          )}
          {out.missing_variables.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-meta font-semibold text-warn">{t.missing}:</span>
              <ul className="flex flex-wrap gap-1" data-testid="preview-missing">
                {out.missing_variables.map((v) => (
                  <li key={v} className="inline-flex items-center gap-1 rounded-sm bg-warn-soft px-1.5 py-0.5 text-meta text-warn">
                    <AlertTriangle className="size-3" aria-hidden />
                    <Ltr className="font-mono">{v}</Ltr>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {errors.length ? (
            <ul className="flex flex-col gap-1 rounded-lg bg-bad-soft p-2 text-meta text-bad" aria-label={t.renderErrors}>
              {errors.map((e, i) => (
                <li key={i} dir="auto">
                  {errorText(e)}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <span className="tabular" data-testid="preview-length">
              {t.length(formatNumber(out.length))}
            </span>
            {out.has_link ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5",
                  purpose === "opening" ? "bg-warn-soft text-warn" : "bg-surface-2",
                )}
              >
                <Link2 className="size-3" aria-hidden />
                {t.hasLink}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
