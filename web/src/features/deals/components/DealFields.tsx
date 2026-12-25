// «بيانات الصفقة» card of the deal page: the stage select (moves at once, through the won/lost dialogs) and the
// fields form saved with PATCH (only changed fields). Choosing a plan refills the value from the catalogue while the
// value is empty or still the previous plan's price.

import { Building2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useProducts, useUpdateDeal } from "@/features/deals/api";
import { isPlan, numText, parseAmount, planOptions, toDateInput, valueAfterPlanChange } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import type { MoveFlow } from "@/features/deals/moveFlow";
import { Field, Panel, SimpleSelect } from "@/features/shared-crm/components/bits";
import { ContactPicker, UserPicker } from "@/features/shared-crm/components/Pickers";
import { crm } from "@/features/shared-crm/i18n";
import type { Deal, DealPatch, Stage } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";

interface Ref {
  id: string | null;
  name: string | null;
}

type Errors = Partial<Record<"value" | "probability", string>>;

function FieldsForm({ deal }: { deal: Deal }) {
  const products = useProducts();
  const update = useUpdateDeal();
  const [plan, setPlan] = useState<string | null>(deal.plan ?? null);
  const [value, setValue] = useState(numText(deal.value_sar));
  const [probability, setProbability] = useState(numText(deal.probability));
  const [closeOn, setCloseOn] = useState(toDateInput(deal.expected_close_on));
  const [contact, setContact] = useState<Ref>({ id: deal.primary_contact_id, name: deal.primary_contact_name ?? null });
  const [owner, setOwner] = useState<Ref>({ id: deal.owner_user_id, name: deal.owner_name ?? null });
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const dirty =
    plan !== (deal.plan ?? null) ||
    value !== numText(deal.value_sar) ||
    probability !== numText(deal.probability) ||
    closeOn !== toDateInput(deal.expected_close_on) ||
    contact.id !== deal.primary_contact_id ||
    owner.id !== deal.owner_user_id;

  function changePlan(next: string | null) {
    setValue(valueAfterPlanChange(value, plan, next, products.data));
    setPlan(next);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: Errors = {};
    const amount = parseAmount(value);
    if (value.trim() && (amount === null || amount < 0)) next.value = dl.form.invalidValue;
    const prob = probability.trim() === "" ? null : Number(probability);
    if (prob !== null && (!Number.isInteger(prob) || prob < 0 || prob > 100)) next.probability = dl.form.invalidProbability;
    setErrors(next);
    if (Object.keys(next).length) return;

    const patch: DealPatch = {};
    const planValue = isPlan(plan) ? plan : null;
    if (planValue !== (deal.plan ?? null)) patch.plan = planValue;
    if (amount !== deal.value_sar || "plan" in patch) patch.value_sar = amount;
    if (prob !== deal.probability) patch.probability = prob;
    if ((closeOn || null) !== (deal.expected_close_on ?? null)) patch.expected_close_on = closeOn || null;
    if (contact.id !== deal.primary_contact_id) patch.primary_contact_id = contact.id;
    if (owner.id !== deal.owner_user_id) patch.owner_user_id = owner.id;
    if (!Object.keys(patch).length) return;
    setServerError(null);
    update
      .mutateAsync({ id: deal.id, ...patch })
      .then(() => toast.success(dl.page.saved))
      .catch((err: unknown) => setServerError(errorMessage(err)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" aria-label={dl.page.fields}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={dl.form.contact}>
          {(id) => (
            <ContactPicker
              id={id}
              value={contact.id}
              valueLabel={contact.name}
              companyId={deal.company_id}
              ariaLabel={dl.form.contact}
              onChange={(cid, label) => setContact({ id: cid, name: label })}
            />
          )}
        </Field>
        <Field label={dl.form.owner}>
          {(id) => (
            <UserPicker id={id} value={owner.id} valueLabel={owner.name} ariaLabel={dl.form.owner} onChange={(uid, label) => setOwner({ id: uid, name: label })} />
          )}
        </Field>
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
              aria-invalid={Boolean(errors.probability)}
              onChange={(e) => setProbability(e.target.value)}
            />
          )}
        </Field>
        <Field label={dl.form.expectedClose}>
          {(id) => <Input id={id} type="date" dir="ltr" className="tabular" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />}
        </Field>
      </div>
      {serverError ? (
        <p role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          {serverError}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={!dirty || update.isPending}>
          {update.isPending ? crm.common.saving : crm.common.save}
        </Button>
      </div>
    </form>
  );
}

export function DealFields({ deal, stages, flow }: { deal: Deal; stages: Stage[]; flow: MoveFlow }) {
  return (
    <Panel title={dl.page.fields} testId="deal-fields">
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium">{dl.form.company}</span>
            <Link
              to={`/companies/${encodeURIComponent(deal.company_id)}`}
              className="inline-flex h-9 min-w-0 items-center gap-2 truncate rounded-md border bg-surface-2 px-3 text-sm font-medium text-brand hover:underline"
              dir="auto"
            >
              <Building2 className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{deal.company_name ?? crm.common.none}</span>
            </Link>
            <p className="text-meta text-muted-foreground">{dl.page.companyFixed}</p>
          </div>
          <Field label={dl.page.stage} hint={dl.page.stageHint}>
            {(id) => (
              <SimpleSelect
                id={id}
                value={deal.stage_id}
                onChange={(v) => {
                  const stage = stages.find((s) => s.id === v);
                  if (stage) flow.request(deal, stage);
                }}
                options={stages.map((s) => ({ value: s.id, label: s.name }))}
                placeholder={deal.stage_name ?? crm.common.selectPlaceholder}
                disabled={stages.length === 0 || flow.busy}
              />
            )}
          </Field>
        </div>
        {/* Remounted when the deal changes on the server, so the form always starts from the saved values. */}
        <FieldsForm key={`${deal.id}:${deal.updated_at}`} deal={deal} />
      </div>
    </Panel>
  );
}
