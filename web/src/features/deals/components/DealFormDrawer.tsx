// Create / edit drawer of a deal: company (required on create, fixed when given), optional title (the API builds
// «اشتراك معمار — <الشركة>»), pipeline + stage, plan with the value auto-filled from /api/products, value,
// probability, expected close, primary contact (scoped to the company) and owner. Errors show inline (message_ar).
// Props are the contract used by the company page («صفقة جديدة») and the deals screen.

import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentUser } from "@/features/auth/api";
import { useCreateDeal, useDeal, useMoveDealSilent, usePipelines, useProducts, useUpdateDeal } from "@/features/deals/api";
import {
  firstOpenStage,
  isPlan,
  numText,
  parseAmount,
  planOptions,
  sortPipelines,
  stagesOf,
  toDateInput,
  valueAfterPlanChange,
} from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import { Drawer } from "@/features/shared-crm/components/Drawer";
import { CompanyPicker, ContactPicker, UserPicker } from "@/features/shared-crm/components/Pickers";
import { crm } from "@/features/shared-crm/i18n";
import type { Deal, DealCreate, DealPatch } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";

export interface DealFormDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this deal; null/undefined creates a new one. */
  dealId?: string | null;
  /** Prefilled values for a new deal. */
  defaults?: { company_id?: string | null; company_name?: string | null; pipeline_id?: string | null; stage_id?: string | null };
  onSaved?: (deal: Deal) => void;
}

interface Ref {
  id: string | null;
  name: string | null;
}

type Errors = Partial<Record<"company" | "value" | "probability" | "lostReason", string>>;

function DealForm({
  deal,
  defaults,
  onDone,
  onCancel,
}: {
  deal?: Deal;
  defaults?: DealFormDrawerProps["defaults"];
  onDone: (deal: Deal) => void;
  onCancel: () => void;
}) {
  const me = useCurrentUser();
  const products = useProducts();
  const pipelines = usePipelines();
  const create = useCreateDeal();
  const update = useUpdateDeal();
  const move = useMoveDealSilent();

  const fixedCompany = Boolean(deal) || Boolean(defaults?.company_id);
  const [company, setCompany] = useState<Ref>({
    id: deal?.company_id ?? defaults?.company_id ?? null,
    name: deal?.company_name ?? defaults?.company_name ?? null,
  });
  const [title, setTitle] = useState(deal?.title ?? "");
  const [pipelineId, setPipelineId] = useState<string | null>(deal?.pipeline_id ?? defaults?.pipeline_id ?? null);
  const [stageId, setStageId] = useState<string | null>(deal?.stage_id ?? defaults?.stage_id ?? null);
  const [plan, setPlan] = useState<string | null>(deal?.plan ?? null);
  const [value, setValue] = useState(numText(deal?.value_sar));
  const [probability, setProbability] = useState(numText(deal?.probability));
  const [closeOn, setCloseOn] = useState(toDateInput(deal?.expected_close_on));
  const [contact, setContact] = useState<Ref>({ id: deal?.primary_contact_id ?? null, name: deal?.primary_contact_name ?? null });
  const [owner, setOwner] = useState<Ref>(
    deal ? { id: deal.owner_user_id, name: deal.owner_name ?? null } : { id: me?.id ?? null, name: me?.name ?? null },
  );
  const [lostReason, setLostReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const list = sortPipelines(pipelines.data);
  const pipeline = list.find((p) => p.id === pipelineId) ?? list[0];
  // A new deal never starts in a lost stage; an existing one may be moved there (with a reason).
  const stageChoices = stagesOf(pipeline).filter((s) => deal || !s.is_lost);
  const stage = stageChoices.find((s) => s.id === stageId) ?? (deal ? undefined : firstOpenStage(pipeline));
  const needsReason = Boolean(deal && stage?.is_lost && stage.id !== deal.stage_id);
  const busy = create.isPending || update.isPending || move.isPending;

  function changePlan(next: string | null) {
    setValue(valueAfterPlanChange(value, plan, next, products.data));
    setPlan(next);
  }

  function validate(): { amount: number | null; prob: number | null } | null {
    const next: Errors = {};
    if (!company.id) next.company = dl.form.companyRequired;
    const amount = parseAmount(value);
    if (value.trim() && (amount === null || amount < 0)) next.value = dl.form.invalidValue;
    const prob = probability.trim() === "" ? null : Number(probability);
    if (prob !== null && (!Number.isInteger(prob) || prob < 0 || prob > 100)) next.probability = dl.form.invalidProbability;
    if (needsReason && !lostReason.trim()) next.lostReason = dl.status.lostReasonRequired;
    setErrors(next);
    return Object.keys(next).length ? null : { amount, prob };
  }

  async function save(amount: number | null, prob: number | null): Promise<Deal> {
    const planValue = isPlan(plan) ? plan : null;
    if (!deal) {
      const body: DealCreate = { company_id: company.id ?? "" };
      if (title.trim()) body.title = title.trim();
      if (pipeline) body.pipeline_id = pipeline.id;
      if (stage) body.stage_id = stage.id;
      if (planValue) body.plan = planValue;
      if (amount !== null) body.value_sar = amount;
      if (prob !== null) body.probability = prob;
      if (closeOn) body.expected_close_on = closeOn;
      if (contact.id) body.primary_contact_id = contact.id;
      if (owner.id) body.owner_user_id = owner.id;
      return create.mutateAsync(body);
    }
    let saved = deal;
    // Stage first: moving to an open stage resets the probability to the stage's, so a typed probability is patched after.
    if (stage && stage.id !== deal.stage_id) {
      saved = await move.mutateAsync({ id: deal.id, stage_id: stage.id, lost_reason: stage.is_lost ? lostReason.trim() : undefined });
    }
    const patch: DealPatch = {};
    if (title.trim() && title.trim() !== deal.title) patch.title = title.trim();
    if (planValue !== (deal.plan ?? null)) patch.plan = planValue;
    if (amount !== deal.value_sar || "plan" in patch) patch.value_sar = amount;
    if (prob !== deal.probability) patch.probability = prob;
    if ((closeOn || null) !== (deal.expected_close_on ?? null)) patch.expected_close_on = closeOn || null;
    if (contact.id !== deal.primary_contact_id) patch.primary_contact_id = contact.id;
    if (owner.id !== deal.owner_user_id) patch.owner_user_id = owner.id;
    if (Object.keys(patch).length) saved = await update.mutateAsync({ id: deal.id, ...patch });
    return saved;
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const ok = validate();
    if (!ok) return;
    setServerError(null);
    save(ok.amount, ok.prob)
      .then((saved) => {
        toast.success(deal ? dl.form.updated : dl.form.created);
        onDone(saved);
      })
      .catch((err: unknown) => setServerError(errorMessage(err)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-full flex-col gap-4" aria-label={deal ? dl.editDeal : dl.newDeal}>
      <Field label={dl.form.company} required={!fixedCompany} error={errors.company} hint={deal ? dl.page.companyFixed : undefined}>
        {(id) => (
          <CompanyPicker
            id={id}
            value={company.id}
            valueLabel={company.name}
            disabled={fixedCompany}
            allowClear={!fixedCompany}
            ariaLabel={dl.form.company}
            onChange={(cid, label) => {
              setCompany({ id: cid, name: label });
              setContact({ id: null, name: null });
              setErrors((x) => ({ ...x, company: undefined }));
            }}
          />
        )}
      </Field>

      <Field label={dl.form.title} hint={deal ? undefined : dl.form.titleHint}>
        {(id) => (
          <Input
            id={id}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={dl.form.titlePlaceholder(company.name ?? "…")}
            maxLength={300}
            className="bidi-auto"
            dir="auto"
          />
        )}
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={dl.form.pipeline}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={pipeline?.id ?? null}
              onChange={(v) => {
                setPipelineId(v);
                setStageId(null);
              }}
              options={list.map((p) => ({ value: p.id, label: p.name }))}
              placeholder={crm.common.selectPlaceholder}
              disabled={list.length === 0}
            />
          )}
        </Field>
        <Field label={dl.form.stage}>
          {(id) => (
            <SimpleSelect
              id={id}
              value={stage?.id ?? null}
              onChange={(v) => setStageId(v)}
              options={stageChoices.map((s) => ({ value: s.id, label: s.name }))}
              placeholder={crm.common.selectPlaceholder}
              disabled={stageChoices.length === 0}
            />
          )}
        </Field>
      </div>

      {needsReason ? (
        <Field label={dl.form.lostReason} required error={errors.lostReason}>
          {(id) => (
            <Textarea
              id={id}
              value={lostReason}
              onChange={(e) => setLostReason(e.target.value)}
              placeholder={dl.status.lostReasonPlaceholder}
              aria-required
              aria-invalid={Boolean(errors.lostReason)}
              maxLength={2000}
              rows={2}
              className="bidi-auto"
              dir="auto"
            />
          )}
        </Field>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={dl.form.plan}>
          {(id) => <SimpleSelect id={id} value={plan} onChange={changePlan} options={planOptions} noneLabel={dl.form.noPlan} />}
        </Field>
        <Field label={dl.form.value} hint={plan === "enterprise" ? dl.form.enterpriseHint : dl.form.valueHint} error={errors.value}>
          {(id) => (
            <Input
              id={id}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              dir="ltr"
              className="tabular text-end"
              value={value}
              aria-invalid={Boolean(errors.value)}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <Field label={dl.form.probability} error={errors.probability}>
          {(id) => (
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              dir="ltr"
              className="tabular text-end"
              value={probability}
              placeholder={stage ? dl.form.probabilityPlaceholder(stage.probability) : undefined}
              aria-invalid={Boolean(errors.probability)}
              onChange={(e) => setProbability(e.target.value)}
            />
          )}
        </Field>
        <Field label={dl.form.expectedClose}>
          {(id) => <Input id={id} type="date" dir="ltr" className="tabular" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />}
        </Field>
      </div>

      <Field label={dl.form.contact} hint={company.id ? undefined : dl.form.contactNeedsCompany}>
        {(id) => (
          <ContactPicker
            id={id}
            value={contact.id}
            valueLabel={contact.name}
            companyId={company.id}
            disabled={!company.id}
            ariaLabel={dl.form.contact}
            onChange={(cid, label) => setContact({ id: cid, name: label })}
          />
        )}
      </Field>

      <Field label={dl.form.owner}>
        {(id) => (
          <UserPicker
            id={id}
            value={owner.id}
            valueLabel={owner.name}
            ariaLabel={dl.form.owner}
            onChange={(uid, label) => setOwner({ id: uid, name: label })}
          />
        )}
      </Field>

      {serverError ? (
        <p role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          {serverError}
        </p>
      ) : null}

      <div className="sticky bottom-0 -mx-4 -mb-4 mt-auto flex justify-end gap-2 border-t bg-card px-4 py-3">
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? crm.common.saving : deal ? dl.form.save : dl.form.create}
        </Button>
      </div>
    </form>
  );
}

export function DealFormDrawer({ open, onOpenChange, dealId, defaults, onSaved }: DealFormDrawerProps) {
  const deal = useDeal(open && dealId ? dealId : null);
  const close = () => onOpenChange(false);
  const done = (d: Deal) => {
    onSaved?.(d);
    close();
  };

  let body;
  if (!dealId) {
    body = <DealForm key="new" defaults={defaults} onCancel={close} onDone={done} />;
  } else if (deal.isPending) {
    body = (
      <div className="flex flex-col gap-4" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-14" />
        ))}
      </div>
    );
  } else if (deal.isError) {
    body = <ErrorState title={dl.form.loadFailed} error={deal.error} onRetry={() => void deal.refetch()} />;
  } else {
    body = <DealForm key={dealId} deal={deal.data} onCancel={close} onDone={done} />;
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} title={dealId ? dl.editDeal : dl.newDeal} testId="deal-drawer">
      {body}
    </Drawer>
  );
}
