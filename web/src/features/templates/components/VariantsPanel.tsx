import { Plus, Save, Trash2, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/features/shared-wa/components/form";
import type { Template, Variant, VariantPatch } from "@/features/shared-wa/types";
import { useAddVariant, useDeleteVariant, useUpdateVariant } from "@/features/templates/api";
import { tt } from "@/features/templates/i18n";
import { parseWeight } from "@/features/templates/model";
import { formatNumber, formatPercent } from "@/lib/format";

const t = tt.variants;

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="tabular text-sm font-semibold" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function VariantRow({ templateId, variant, totalWeight }: { templateId: string; variant: Variant; totalWeight: number }) {
  const update = useUpdateVariant();
  const del = useDeleteVariant();
  const [label, setLabel] = useState(variant.label);
  const [weight, setWeight] = useState(String(variant.weight));
  const [body, setBody] = useState(variant.body);
  const [confirming, setConfirming] = useState(false);
  const labelId = useId();
  const weightId = useId();
  const bodyId = useId();

  const w = parseWeight(weight);
  const valid = w !== null && body.trim().length > 0 && label.trim().length > 0;
  const patch: VariantPatch = {};
  if (label.trim() !== variant.label) patch.label = label.trim();
  if (w !== null && w !== variant.weight) patch.weight = w;
  if (body !== variant.body) patch.body = body;
  const dirty = Object.keys(patch).length > 0;
  const share = totalWeight > 0 ? (w ?? variant.weight) / totalWeight : null;
  const stats = variant.stats;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || !dirty) return;
    update.mutate({ templateId, variantId: variant.id, patch }, { onSuccess: () => toast.success(t.saved) });
  }

  return (
    <li className="rounded-xl border bg-card p-3" data-testid="variant-row" data-variant-id={variant.id}>
      <form onSubmit={save} className="flex flex-col gap-3" noValidate>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex w-20 flex-col gap-1.5">
            <Label htmlFor={labelId}>{t.label}</Label>
            <Input
              id={labelId}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              dir="auto"
              maxLength={20}
              aria-label={t.labelOf(variant.label)}
            />
          </div>
          <div className="flex w-24 flex-col gap-1.5">
            <Label htmlFor={weightId}>{t.weight}</Label>
            <Input
              id={weightId}
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              dir="ltr"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              aria-label={t.weightOf(variant.label)}
              aria-invalid={w === null || undefined}
              className="tabular"
            />
          </div>
          {share !== null ? <span className="pb-2 text-meta text-muted-foreground tabular">{t.share(formatPercent(share))}</span> : null}
          <dl className="ms-auto flex gap-4">
            <Stat label={t.sent} value={formatNumber(stats.sent ?? 0)} testId="variant-sent" />
            <Stat label={t.replied} value={formatNumber(stats.replied ?? 0)} testId="variant-replied" />
            <Stat label={t.rate} value={formatPercent(stats.reply_rate)} testId="variant-rate" />
          </dl>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={bodyId} className="sr-only">
            {t.bodyOf(variant.label)}
          </Label>
          <Textarea
            id={bodyId}
            dir="auto"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="min-h-20 leading-7"
            aria-label={t.bodyOf(variant.label)}
          />
        </div>
        {w === null ? (
          <p role="alert" className="text-meta text-bad">
            {t.weightInvalid}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden />
            {t.remove}
          </Button>
          <Button type="submit" size="sm" disabled={!valid || !dirty || update.isPending}>
            <Save aria-hidden />
            {t.save}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t.removeTitle(variant.label)}
        description={t.removeBody}
        confirmLabel={t.remove}
        variant="danger"
        onConfirm={() =>
          del.mutateAsync({ templateId, variantId: variant.id }).then(() => {
            toast.success(t.removed);
          })
        }
      />
    </li>
  );
}

function NewVariantForm({ templateId, initialBody, onDone }: { templateId: string; initialBody: string; onDone: () => void }) {
  const add = useAddVariant();
  const [label, setLabel] = useState("");
  const [weight, setWeight] = useState("1");
  const [body, setBody] = useState(initialBody);
  const labelId = useId();
  const weightId = useId();
  const bodyId = useId();
  const w = parseWeight(weight);
  const valid = w !== null && body.trim().length > 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || w === null) return;
    add.mutate(
      { templateId, body: { label: label.trim() || null, body, weight: w } },
      {
        onSuccess: () => {
          toast.success(t.added);
          onDone();
        },
      },
    );
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3 rounded-xl border border-dashed bg-surface-2/50 p-3"
      noValidate
      data-testid="new-variant"
      aria-label={t.newTitle}
    >
      <p className="text-sm font-semibold">{t.newTitle}</p>
      <div className="flex flex-wrap gap-3">
        <div className="flex w-28 flex-col gap-1.5">
          <Label htmlFor={labelId}>{t.label}</Label>
          <Input id={labelId} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t.labelAuto} dir="auto" maxLength={20} />
        </div>
        <div className="flex w-24 flex-col gap-1.5">
          <Label htmlFor={weightId}>{t.weight}</Label>
          <Input
            id={weightId}
            type="number"
            inputMode="numeric"
            min={1}
            dir="ltr"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            className="tabular"
          />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={bodyId}>{t.body}</Label>
        <Textarea id={bodyId} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} className="min-h-20 leading-7" />
      </div>
      {w === null ? <p className="text-meta text-bad">{t.weightInvalid}</p> : null}
      {!body.trim() ? <p className="text-meta text-muted-foreground">{t.bodyRequired}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          <X aria-hidden />
          {t.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={!valid || add.isPending}>
          <Plus aria-hidden />
          {t.create}
        </Button>
      </div>
    </form>
  );
}

/** Variants of a saved template: label, body and weight per variant with its own results; add, save, delete. */
export function VariantsPanel({ template, mainBody }: { template: Template; mainBody: string }) {
  const [adding, setAdding] = useState(false);
  const variants = template.variants;
  const totalWeight = variants.reduce((sum, v) => sum + Math.max(0, v.weight), 0);
  return (
    <Panel
      title={t.title}
      description={t.description}
      testId="variants-panel"
      actions={
        adding ? null : (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            {t.add}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {variants.length === 0 && !adding ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}
        {variants.length ? (
          <ul className="flex flex-col gap-3">
            {variants.map((v) => (
              <VariantRow key={`${v.id}:${v.updated_at}`} templateId={template.id} variant={v} totalWeight={totalWeight} />
            ))}
          </ul>
        ) : null}
        {adding ? <NewVariantForm templateId={template.id} initialBody={mainBody} onDone={() => setAdding(false)} /> : null}
      </div>
    </Panel>
  );
}
