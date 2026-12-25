import { CircleCheck, CircleSlash, X } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCampaignOptions, useEnroll } from "@/features/sequences/api";
import { st } from "@/features/sequences/i18n";
import { skipItems, type SkipItem } from "@/features/sequences/model";
import { CompanyPicker, type PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import { SimpleSelect } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { EnrollOut } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";

const t = st.enroll;
const STATUSES = ["sent", "delivered", "read"];

function SkipRow({ item, names }: { item: SkipItem; names: Record<string, string> }) {
  const id = item.company_id ?? "";
  const name = item.company_name || names[id] || (id ? t.company(id) : wa.common.none);
  const reason = item.message_ar || (item.reason ? labelOf(t.skipReason, item.reason) : wa.common.none);
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 border-b py-1.5 last:border-0" data-testid="skip-row">
      <span className="min-w-0 truncate font-medium" dir="auto">
        {name}
      </span>
      <span className="text-meta text-muted-foreground">{reason}</span>
    </li>
  );
}

function EnrollResult({ result, names }: { result: EnrollOut; names: Record<string, string> }) {
  const skipped = skipItems(result.skipped);
  return (
    <div className="flex flex-col gap-3" role="status" data-testid="enroll-result">
      <p className="flex items-center gap-2 rounded-lg bg-ok-soft p-3 text-sm font-medium text-ok">
        <CircleCheck className="size-4 shrink-0" aria-hidden />
        {t.enrolled(formatNumber(result.enrolled))}
      </p>
      {skipped.length ? (
        <div className="rounded-lg border p-3">
          <p className="mb-1 flex items-center gap-2 text-sm font-semibold text-muted-foreground">
            <CircleSlash className="size-4 shrink-0" aria-hidden />
            {t.skipped(formatNumber(skipped.length))}
          </p>
          <ul className="text-sm">
            {skipped.map((s, i) => (
              <SkipRow key={`${s.company_id ?? ""}:${i}`} item={s} names={names} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

interface EnrollDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sequenceId: string;
}

/** Enroll companies (picker) or a campaign's recipients by status; shows {enrolled, skipped[] with reasons}. */
export function EnrollDialog({ open, onOpenChange, sequenceId }: EnrollDialogProps) {
  const enroll = useEnroll(sequenceId);
  const [tab, setTab] = useState("companies");
  const [companies, setCompanies] = useState<PickedCompany[]>([]);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<string[]>(STATUSES);
  const campaigns = useCampaignOptions(open && tab === "campaign");
  const campaignFieldId = useId();
  const result = enroll.data;
  const names = Object.fromEntries(companies.map((c) => [c.id, c.name]));

  function close(next: boolean) {
    onOpenChange(next);
    if (!next) {
      enroll.reset();
      setCompanies([]);
      setCampaignId(null);
      setStatuses(STATUSES);
      setTab("companies");
    }
  }

  const canSubmit =
    !enroll.isPending && (tab === "companies" ? companies.length > 0 : Boolean(campaignId) && statuses.length > 0);

  function submit() {
    if (!canSubmit) return;
    if (tab === "companies") enroll.mutate({ company_ids: companies.map((c) => c.id) });
    else enroll.mutate({ campaign_id: campaignId, recipient_status: STATUSES.filter((s) => statuses.includes(s)) });
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg" data-testid="enroll-dialog">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{t.description}</DialogDescription>
        </DialogHeader>

        {result ? (
          <EnrollResult result={result} names={names} />
        ) : (
          <Tabs value={tab} onValueChange={setTab} className="min-w-0">
            <TabsList className="w-full">
              <TabsTrigger value="companies">{t.tabCompanies}</TabsTrigger>
              <TabsTrigger value="campaign">{t.tabCampaign}</TabsTrigger>
            </TabsList>
            <TabsContent value="companies" className="flex min-w-0 flex-col gap-3 pt-2">
              <CompanyPicker
                value={null}
                label={t.addCompany}
                placeholder={wa.picker.companyPlaceholder}
                onChange={(c) => {
                  if (c && !companies.some((x) => x.id === c.id)) setCompanies((old) => [...old, c]);
                }}
                testId="enroll-company-picker"
              />
              <div>
                <p className="mb-1.5 text-meta font-semibold text-muted-foreground">{t.companies}</p>
                {companies.length ? (
                  <ul className="flex flex-wrap gap-1.5" data-testid="enroll-companies">
                    {companies.map((c) => (
                      <li key={c.id} className="inline-flex items-center gap-1 rounded-sm border bg-surface-2 py-0.5 ps-2 pe-0.5 text-sm">
                        <span dir="auto" className="max-w-48 truncate">
                          {c.name}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t.removeCompany(c.name)}
                          onClick={() => setCompanies((old) => old.filter((x) => x.id !== c.id))}
                        >
                          <X aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">{t.noCompanies}</p>
                )}
              </div>
            </TabsContent>
            <TabsContent value="campaign" className="flex min-w-0 flex-col gap-4 pt-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={campaignFieldId}>{t.campaign}</Label>
                <SimpleSelect
                  id={campaignFieldId}
                  value={campaignId}
                  onChange={setCampaignId}
                  placeholder={campaigns.isPending ? wa.picker.searching : t.campaignPlaceholder}
                  options={(campaigns.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
                  disabled={!campaigns.data?.length}
                  testId="enroll-campaign"
                />
                {campaigns.isError ? <p className="text-meta text-bad">{errorMessage(campaigns.error)}</p> : null}
                {campaigns.isSuccess && !campaigns.data.length ? <p className="text-meta text-muted-foreground">{t.noCampaigns}</p> : null}
              </div>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t.statuses}</legend>
                <div className="flex flex-wrap gap-4">
                  {STATUSES.map((s) => (
                    <StatusCheck
                      key={s}
                      label={t.status[s] ?? s}
                      checked={statuses.includes(s)}
                      onChange={(v) => setStatuses((old) => (v ? [...old, s] : old.filter((x) => x !== s)))}
                    />
                  ))}
                </div>
                {!statuses.length ? <p className="text-meta text-bad">{t.statusRequired}</p> : null}
              </fieldset>
            </TabsContent>
          </Tabs>
        )}

        {enroll.isError ? (
          <p role="alert" className="rounded-lg bg-bad-soft p-2 text-sm text-bad">
            {errorMessage(enroll.error)}
          </p>
        ) : null}

        <DialogFooter>
          {result ? (
            <>
              <Button variant="outline" onClick={() => enroll.reset()}>
                {t.again}
              </Button>
              <Button onClick={() => close(false)}>{t.close}</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)}>
                {ar.common.cancel}
              </Button>
              <Button onClick={submit} disabled={!canSubmit} data-testid="enroll-submit">
                {enroll.isPending ? t.submitting : t.submit}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusCheck({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="font-normal">
        {label}
      </Label>
    </div>
  );
}
