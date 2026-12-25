// «طلب من الموقع»: a website request whose phone, e-mail or company name matched this
// company. The API never changes a matched record; the request waits in research_json._intake_pending until a
// person merges it («دمج»: the submitted phone / e-mail join a contact of the company or a new contact) or
// dismisses it («تجاهل»).

import { Combine, Globe, Loader2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { intakeRequests, useIntakeReview, type IntakeRequest } from "@/features/companies/api";
import { companiesText } from "@/features/companies/i18n";
import type { CompanyDetail } from "@/features/shared-crm/types";
import { Field, SimpleSelect } from "@/features/shared-wa/components/form";
import { errorMessage } from "@/lib/api/client";
import { formatRelative } from "@/lib/format";

const t = companiesText.intake;
const NEW = "__new";

function MergeDialog({ company, request, onClose }: { company: CompanyDetail; request: IntakeRequest; onClose: () => void }) {
  const review = useIntakeReview(company.id);
  const contacts = company.contacts ?? [];
  const matched = contacts.find((c) => c.id === request.matched_contact_id);
  const [target, setTarget] = useState<string>(matched ? matched.id : NEW);
  const [name, setName] = useState(request.contact_name ?? "");
  const submit = () =>
    review.mutate(
      { action: "merge", body: target === NEW ? { entry_id: request.id, full_name: name.trim() || null } : { entry_id: request.id, contact_id: target } },
      {
        onSuccess: (r) => {
          const added = r.added_channels.length;
          toast.success(added ? t.merged(added) : t.mergedNothing);
          onClose();
        },
      },
    );
  return (
    <Dialog open onOpenChange={(o) => !o && !review.isPending && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="intake-merge-dialog">
        <DialogHeader>
          <DialogTitle>{t.mergeTitle}</DialogTitle>
          <DialogDescription>{t.mergeDescription}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Field label={t.target}>
            {(id) => (
              <SimpleSelect
                id={id}
                value={target}
                onChange={(v) => setTarget(v ?? NEW)}
                options={[...contacts.map((c) => ({ value: c.id, label: c.full_name })), { value: NEW, label: t.newContact }]}
                testId="intake-merge-target"
              />
            )}
          </Field>
          {target === NEW ? (
            <Field label={t.newContactName}>
              {(id) => <Input id={id} dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.defaultName} maxLength={200} data-testid="intake-merge-name" />}
            </Field>
          ) : null}
          {review.isError ? (
            <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {errorMessage(review.error)}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={review.isPending}>
            {t.cancel}
          </Button>
          <Button onClick={submit} disabled={review.isPending} data-testid="intake-merge-confirm">
            {review.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Combine aria-hidden />}
            {t.merge}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequestRow({ company, request }: { company: CompanyDetail; request: IntakeRequest }) {
  const review = useIntakeReview(company.id);
  const [merging, setMerging] = useState(false);
  const dismiss = () =>
    review.mutate(
      { action: "dismiss", body: { entry_id: request.id } },
      { onSuccess: () => toast.success(t.dismissed), onError: (e) => toast.error(errorMessage(e)) },
    );
  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card p-3" data-testid="intake-request">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        <span>{t.matchedBy(t.matchLabels[request.matched_by ?? ""] ?? request.matched_by ?? "—")}</span>
        {request.at ? <span>{formatRelative(request.at)}</span> : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {request.company_name && request.company_name !== company.name ? (
          <>
            <dt className="text-muted-foreground">{t.submittedCompany}</dt>
            <dd dir="auto">{request.company_name}</dd>
          </>
        ) : null}
        {request.contact_name ? (
          <>
            <dt className="text-muted-foreground">{t.name}</dt>
            <dd dir="auto">{request.contact_name}</dd>
          </>
        ) : null}
        {request.phone ? (
          <>
            <dt className="text-muted-foreground">{t.phone}</dt>
            <dd>
              <Ltr className="tabular">{request.phone}</Ltr>
            </dd>
          </>
        ) : null}
        {request.email ? (
          <>
            <dt className="text-muted-foreground">{t.email}</dt>
            <dd>
              <Ltr>{request.email}</Ltr>
            </dd>
          </>
        ) : null}
        {request.note ? (
          <>
            <dt className="text-muted-foreground">{t.note}</dt>
            <dd dir="auto" className="whitespace-pre-wrap">
              {request.note}
            </dd>
          </>
        ) : null}
      </dl>
      {request.matched_contact_name ? <p className="text-meta text-muted-foreground">{t.matchedContact(request.matched_contact_name)}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setMerging(true)} disabled={review.isPending} data-testid="intake-merge">
          <Combine aria-hidden />
          {t.merge}
        </Button>
        <Button size="sm" variant="ghost" onClick={dismiss} disabled={review.isPending} data-testid="intake-dismiss">
          <X aria-hidden />
          {t.dismiss}
        </Button>
      </div>
      {merging ? <MergeDialog company={company} request={request} onClose={() => setMerging(false)} /> : null}
    </li>
  );
}

/** Nothing when no website request waits on the company. */
export function IntakeRequestsCard({ company }: { company: CompanyDetail }) {
  const requests = intakeRequests(company);
  if (!requests.length) return null;
  return (
    <section aria-labelledby="intake-title" className="flex flex-col gap-3 rounded-xl border border-warn/40 bg-warn-soft p-4" data-testid="intake-card">
      <div className="flex items-start gap-2">
        <Globe className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
        <div className="min-w-0">
          <h2 id="intake-title" className="text-title font-semibold">
            {t.title}
            {requests.length > 1 ? <span className="ms-2 text-meta tabular text-muted-foreground">{requests.length}</span> : null}
          </h2>
          <p className="text-sm text-muted-foreground">{t.description}</p>
        </div>
      </div>
      <ul className="flex flex-col gap-2">
        {[...requests].reverse().map((r) => (
          <RequestRow key={r.id} company={company} request={r} />
        ))}
      </ul>
    </section>
  );
}
