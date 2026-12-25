import { useQuery } from "@tanstack/react-query";
import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Users } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  campaignKeys,
  useCreateCampaign,
  useRecipients,
  useSetAudience,
  useUpdateCampaign,
} from "@/features/campaigns/api";
import { ChannelCell, FilterChips, InlineError, ReasonsText, Stat } from "@/features/campaigns/components/bits";
import { AudiencePicker } from "@/features/campaigns/components/wizard/AudiencePicker";
import { NextButton, StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { audienceOf, count, reasonText, toSelection, type Selection } from "@/features/campaigns/model";
import { fetchCompanyBriefs, type CompanyBriefQuery, type CompanyFilter } from "@/features/companies/api";
import { useSettings } from "@/features/settings/api";
import { DEFAULT_SENDING_POLICY, withDefaults } from "@/features/settings/defaults";
import { RecipientStatusChip } from "@/features/shared-wa/components/chips";
import { Field, Panel } from "@/features/shared-wa/components/form";
import { Pager } from "@/features/shared-wa/components/Pager";
import type { Campaign, Recipient } from "@/features/shared-wa/types";
import { formatNumber } from "@/lib/format";

const a = ct.audience;
const PAGE_SIZE = 25;

const RECIPIENT_FILTERS: Record<string, string[] | undefined> = {
  "": undefined,
  included: ["pending", "approved"],
  excluded: ["excluded"],
};

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
}

/** The company filter of a campaign saved before the picker (its audience was a filter, not ticked ids). */
function legacyFilter(saved: Record<string, unknown>): CompanyFilter | null {
  const f: CompanyFilter = {};
  if (typeof saved.q === "string" && saved.q) f.q = saved.q;
  for (const k of ["audit_class", "city", "lifecycle_stage", "tag"] as const) {
    const v = stringList(saved[k]);
    if (v.length) f[k] = v;
  }
  if (typeof saved.owner_user_id === "string" && saved.owner_user_id) f.owner_user_id = saved.owner_user_id;
  if (typeof saved.has_verified_mobile === "boolean") f.has_verified_mobile = saved.has_verified_mobile;
  if (typeof saved.min_score === "number") f.min_score = saved.min_score;
  if (typeof saved.targeting_decision === "string" && saved.targeting_decision) f.targeting_decision = saved.targeting_decision;
  return Object.keys(f).length ? f : null;
}

/** Visits of the audience step (each mount reads the saved selection afresh). */
let visits = 0;

function sameIds(x: string[], y: string[]): boolean {
  if (x.length !== y.length) return false;
  const set = new Set(x);
  return y.every((id) => set.has(id));
}

interface AudienceStepProps {
  campaign: Campaign | undefined;
  /** `?company_ids=` from the companies screen (only for a new campaign). */
  passedIds: string[];
  onNext: () => void;
}

/**
 * Step 1: name, the companies (filter + tick in the picker; pre-ticked from `?company_ids=` or the saved audience),
 * "not contacted in N days" → POST /audience {company_ids} → summary + recipients table.
 */
export function AudienceStep({ campaign, passedIds, onNext }: AudienceStepProps) {
  const navigate = useNavigate();
  const settings = useSettings();

  // Where the selection starts, fixed at mount: the saved ticked ids; for an audience resolved before the picker,
  // the companies its saved filter matches ({} = every active company); or the ids passed from the companies
  // screen.
  const [start] = useState(() => {
    const saved = (campaign?.audience_filter_json ?? {}) as Record<string, unknown>;
    const ids = campaign ? stringList(saved.company_ids) : passedIds;
    const legacy = campaign && !ids.length && audienceOf(campaign) ? (legacyFilter(saved) ?? {}) : null;
    const query: CompanyBriefQuery | null = ids.length
      ? { ids, is_archived: null }
      : legacy
        ? { ...legacy, is_archived: false }
        : null;
    const filter = legacy && Object.keys(legacy).length ? legacy : null;
    return { filter, query, visit: ++visits };
  });
  const restore = useQuery({
    // One read per visit of the step (a cached copy could predate the last «تحديد الجمهور»); the key stays small
    // however many ids the selection has.
    queryKey: campaignKeys.selection(start.visit),
    queryFn: ({ signal }) => fetchCompanyBriefs(start.query ?? {}, signal),
    enabled: start.query !== null,
    gcTime: 0,
    staleTime: Infinity,
    meta: { silent: true },
  });

  const [selected, setSelected] = useState<Selection>({});
  // The ids the current recipients were built from (null: no audience yet); the selection differs → re-resolve.
  const [baseline, setBaseline] = useState<string[] | null>(null);
  const [restored, setRestored] = useState(start.query === null);
  if (!restored && restore.data) {
    const items = restore.data.items;
    setRestored(true);
    // merged: rows ticked while the restore was loading stay ticked (and then count as a change)
    setSelected((prev) => ({ ...toSelection(items), ...prev }));
    if (campaign) setBaseline(items.map((c) => c.id));
  }

  const [name, setName] = useState(campaign?.name ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [days, setDays] = useState<string>(campaign?.dedupe_days != null ? String(campaign.dedupe_days) : "");
  const [error, setError] = useState<unknown>(null);
  // The draft created by a first «تحديد الجمهور» whose audience call then failed: a retry reuses it.
  const [createdId, setCreatedId] = useState<string | null>(null);

  const create = useCreateCampaign();
  const update = useUpdateCampaign(campaign?.id ?? createdId ?? "");
  const audience = useSetAudience();
  const busy = create.isPending || update.isPending || audience.isPending;

  const policyDays = withDefaults(settings.data?.sending_policy, DEFAULT_SENDING_POLICY).dedupe_days;
  const effectiveDays = days === "" ? (campaign?.dedupe_days ?? policyDays) : Number(days);

  const summary = audienceOf(campaign);
  const included = campaign ? count(campaign.counts, "pending", "approved") || (summary?.included ?? 0) : 0;
  const selectedIds = useMemo(() => Object.keys(selected), [selected]);
  const changed = useMemo(
    () => Boolean(campaign && summary) && baseline !== null && !sameIds(selectedIds, baseline),
    [campaign, summary, baseline, selectedIds],
  );

  async function resolve() {
    const trimmed = name.trim();
    setNameError(trimmed ? null : a.nameRequired);
    setSelectionError(selectedIds.length ? null : a.selectionRequired);
    if (!trimmed || !selectedIds.length) return;
    setError(null);
    const dedupe = Number.isFinite(effectiveDays) ? Math.max(0, Math.round(effectiveDays)) : policyDays;
    const ids = [...selectedIds];
    try {
      let id = campaign?.id ?? createdId;
      if (!id) {
        id = (await create.mutateAsync({ name: trimmed, dedupe_days: dedupe })).id;
        setCreatedId(id);
      } else if (!campaign || trimmed !== campaign.name || dedupe !== campaign.dedupe_days) {
        await update.mutateAsync({ name: trimmed, dedupe_days: dedupe });
      }
      await audience.mutateAsync({ id, filter: { company_ids: ids } });
      setBaseline(ids);
      if (!campaign) void navigate(`/campaigns/${id}/wizard?step=1`, { replace: true });
    } catch (err) {
      setError(err);
    }
  }

  return (
    <StepFrame
      n={1}
      title={a.title}
      description={a.description}
      testId="step-audience"
      next={<NextButton disabled={!campaign || included === 0 || busy || changed || !restored} onClick={onNext} testId="wizard-next" />}
    >
      <Panel>
        <div className="flex flex-col gap-4">
          <Field label={a.name} required error={nameError}>
            {(id) => (
              <Input
                id={id}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={a.namePlaceholder}
                dir="auto"
                maxLength={200}
                aria-invalid={nameError ? true : undefined}
              />
            )}
          </Field>

          <AudiencePicker
            selected={selected}
            onChange={setSelected}
            initialFilter={start.filter ?? undefined}
            restoring={!restored}
          />
          {restore.isError ? (
            <div className="flex flex-wrap items-center gap-2">
              <InlineError error={restore.error} testId="selection-error" className="flex-1" />
              <Button type="button" variant="outline" size="sm" onClick={() => void restore.refetch()}>
                {a.retryRestore}
              </Button>
            </div>
          ) : null}
          {selectionError && !selectedIds.length ? (
            <p role="alert" className="text-sm text-bad">
              {selectionError}
            </p>
          ) : null}

          <Field label={a.notContacted} hint={a.notContactedHint} className="max-w-xs">
            {(id) => (
              <Input
                id={id}
                type="number"
                inputMode="numeric"
                min={0}
                max={3650}
                value={days === "" ? String(effectiveDays) : days}
                onChange={(e) => setDays(e.target.value)}
                className="tabular"
              />
            )}
          </Field>

          <InlineError error={error} testId="audience-error" />
          {changed ? (
            <p role="status" className="text-sm text-warn" data-testid="selection-changed">
              {a.selectionChanged}
            </p>
          ) : null}

          <div>
            <Button type="button" onClick={() => void resolve()} disabled={busy || !restored} data-testid="resolve-audience">
              <Users aria-hidden />
              {busy ? a.resolving : summary ? a.reresolve : a.resolve}
            </Button>
          </div>
        </div>
      </Panel>

      {campaign && summary ? <AudienceSummaryCard summary={summary} /> : null}
      {campaign && summary ? <AudienceRecipients campaignId={campaign.id} /> : null}
      {campaign && summary && included === 0 ? <p className="text-sm text-warn">{a.noIncluded}</p> : null}
    </StepFrame>
  );
}

function AudienceSummaryCard({ summary }: { summary: { total: number; included: number; excluded: number; by_reason: Record<string, number> } }) {
  const reasons = Object.entries(summary.by_reason ?? {}).filter(([, n]) => n > 0);
  return (
    <Panel title={a.summary} testId="audience-summary">
      <div className="grid grid-cols-3 gap-3">
        <Stat label={a.total} value={formatNumber(summary.total)} testId="audience-total" />
        <Stat label={a.included} value={formatNumber(summary.included)} testId="audience-included" />
        <Stat label={a.excluded} value={formatNumber(summary.excluded)} testId="audience-excluded" />
      </div>
      <div className="mt-3">
        <h3 className="mb-1 text-sm font-semibold text-muted-foreground">{a.byReason}</h3>
        {reasons.length ? (
          <ul className="flex flex-col gap-1" aria-label={a.byReason}>
            {reasons.map(([code, n]) => (
              <li key={code} data-reason={code} className="flex items-center justify-between gap-3 border-b py-1 text-sm last:border-0">
                <span>{reasonText(code)}</span>
                <span className="font-semibold tabular">{formatNumber(n)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{a.noneExcluded}</p>
        )}
      </div>
    </Panel>
  );
}

function AudienceRecipients({ campaignId }: { campaignId: string }) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const recipients = useRecipients(campaignId, { status: RECIPIENT_FILTERS[filter], page, page_size: PAGE_SIZE });
  const columns = useMemo<ColumnDef<Recipient>[]>(
    () => [
      {
        id: "company",
        header: a.col.company,
        cell: ({ row }) => <span dir="auto" className="font-medium">{row.original.company_name ?? "—"}</span>,
      },
      { id: "contact", header: a.col.contact, cell: ({ row }) => <span dir="auto">{row.original.contact_name ?? "—"}</span> },
      { id: "channel", header: a.col.channel, cell: ({ row }) => <ChannelCell phone={row.original.phone} waExists={row.original.wa_exists} /> },
      { id: "status", header: a.col.status, cell: ({ row }) => <RecipientStatusChip status={row.original.status} /> },
      {
        id: "reasons",
        header: a.col.reasons,
        cell: ({ row }) => (row.original.status === "excluded" ? <ReasonsText preflight={row.original.preflight} /> : <span className="text-faint">—</span>),
      },
    ],
    [],
  );
  const table = useReactTable({
    data: recipients.data?.items ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => r.id,
    manualPagination: true,
  });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-title font-semibold">{a.recipients}</h3>
      <DataTableShell
        table={table}
        label={a.recipients}
        isLoading={recipients.isPending}
        error={recipients.isError ? recipients.error : undefined}
        onRetry={() => void recipients.refetch()}
        toolbar={
          <FilterChips
            label={a.recipients}
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setPage(1);
            }}
            options={[
              { value: "", label: a.filterAll },
              { value: "included", label: a.filterIncluded },
              { value: "excluded", label: a.filterExcluded },
            ]}
          />
        }
        empty={<EmptyState compact title={a.emptyRecipients} className="border-0" />}
      />
      {recipients.data && recipients.data.total > PAGE_SIZE ? (
        <Pager page={page} pageSize={PAGE_SIZE} total={recipients.data.total} onPageChange={setPage} />
      ) : null}
    </div>
  );
}
