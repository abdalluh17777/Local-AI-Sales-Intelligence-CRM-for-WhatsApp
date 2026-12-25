import { CalendarClock, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { usePlanCampaign, type PlanIn } from "@/features/campaigns/api";
import { InlineError, Notice } from "@/features/campaigns/components/bits";
import { PlanChart, PlanVerdict } from "@/features/campaigns/components/wizard/PlanView";
import { NextButton, StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { defaultWindow, fromRiyadhInput, planOf, toRiyadhInput } from "@/features/campaigns/model";
import { useSettings } from "@/features/settings/api";
import { DEFAULT_BUSINESS_HOURS, DEFAULT_SENDING_POLICY, withDefaults } from "@/features/settings/defaults";
import { errorDetail, hasCode, useWaAccounts } from "@/features/shared-wa/api";
import { WaStatusDot } from "@/features/shared-wa/components/chips";
import { Field, Panel } from "@/features/shared-wa/components/form";
import type { Campaign, PlanOut, WaAccount, WindowTooSmall } from "@/features/shared-wa/types";
import { formatDateTime, formatNumber } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const s = ct.schedule;
const WEEK = [0, 1, 2, 3, 4, 5, 6];

/** Step 4: window, business days/hours, accounts and pacing → POST /plan → timeline + capacity verdict. */
export function ScheduleStep(props: { campaign: Campaign; onBack: () => void; onNext: () => void }) {
  const settings = useSettings();
  const accounts = useWaAccounts();
  const showSkeleton = useDelayedFlag(settings.isPending || accounts.isPending);
  if (settings.isPending || accounts.isPending) {
    return (
      <StepFrame n={4} title={s.title} description={s.description} onBack={props.onBack}>
        {showSkeleton ? <Skeleton className="h-96 w-full" /> : <div className="h-96" />}
      </StepFrame>
    );
  }
  return <ScheduleForm {...props} settingsData={settings.data} accounts={accounts.data ?? []} />;
}

interface FormProps {
  campaign: Campaign;
  onBack: () => void;
  onNext: () => void;
  settingsData: Record<string, unknown> | undefined;
  accounts: WaAccount[];
}

function numOr(value: string, fallback: number | null): number | null {
  if (value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function ScheduleForm({ campaign, onBack, onNext, settingsData, accounts }: FormProps) {
  const hours = withDefaults(campaign.business_hours_json ?? settingsData?.business_hours, DEFAULT_BUSINESS_HOURS);
  const policy = withDefaults(settingsData?.sending_policy, DEFAULT_SENDING_POLICY);
  const dw = defaultWindow();
  const connected = accounts.filter((a) => a.status === "connected");
  const defaultAccounts = (() => {
    const chosen = campaign.wa_account_ids.filter((id) => accounts.some((a) => a.id === id));
    if (chosen.length) return chosen;
    const def = connected.filter((a) => a.is_default);
    return (def.length ? def : connected).map((a) => a.id);
  })();

  const [start, setStart] = useState(toRiyadhInput(campaign.window_start ?? dw.start));
  const [end, setEnd] = useState(toRiyadhInput(campaign.window_end ?? dw.end));
  const [days, setDays] = useState<number[]>(hours.days);
  const [hStart, setHStart] = useState(hours.start);
  const [hEnd, setHEnd] = useState(hours.end);
  const [picked, setPicked] = useState<string[]>(defaultAccounts);
  const [dailyCap, setDailyCap] = useState(campaign.daily_cap != null ? String(campaign.daily_cap) : "");
  const [minGap, setMinGap] = useState(String(campaign.min_gap_seconds ?? policy.min_gap_seconds));
  const [jitter, setJitter] = useState(String(campaign.jitter_pct ?? policy.jitter_pct));
  const [noLinks, setNoLinks] = useState(campaign.no_links_first ?? policy.no_links_first);
  const [dedupe, setDedupe] = useState(String(campaign.dedupe_days ?? policy.dedupe_days));
  const [plan, setPlan] = useState<PlanOut | null>(null);
  const [dirty, setDirty] = useState(false);
  const [tooSmall, setTooSmall] = useState<Partial<WindowTooSmall> | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const planner = usePlanCampaign(campaign.id);

  const saved = planOf(campaign);
  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  function body(endOverride?: string): PlanIn | null {
    const ws = fromRiyadhInput(start);
    const we = fromRiyadhInput(endOverride ?? end);
    if (!ws || !we || new Date(we) <= new Date(ws)) {
      setFormError(s.invalidWindow);
      return null;
    }
    const ids = picked.filter((id) => connected.some((a) => a.id === id));
    if (!ids.length) {
      setFormError(s.needAccount);
      return null;
    }
    if (!days.length || hEnd <= hStart) {
      setFormError(!days.length ? ar.validation.atLeastOneDay : ar.validation.endAfterStart);
      return null;
    }
    setFormError(null);
    return {
      window_start: ws,
      window_end: we,
      business_hours_json: { days: [...days].sort((x, y) => x - y), start: hStart, end: hEnd, timezone: hours.timezone || "Asia/Riyadh" },
      wa_account_ids: ids,
      daily_cap: numOr(dailyCap, null),
      min_gap_seconds: numOr(minGap, policy.min_gap_seconds),
      jitter_pct: numOr(jitter, policy.jitter_pct),
      no_links_first: noLinks,
      dedupe_days: numOr(dedupe, policy.dedupe_days),
    };
  }

  function runPlan(endOverride?: string) {
    const b = body(endOverride);
    if (!b) return;
    setTooSmall(null);
    planner.mutate(b, {
      onSuccess: (result) => {
        setPlan(result);
        setDirty(false);
      },
      onError: (err) => {
        setPlan(null);
        if (hasCode(err, "window_too_small")) setTooSmall(errorDetail<WindowTooSmall>(err));
      },
    });
  }

  function applySuggestion() {
    const suggested = tooSmall?.suggested_window_end;
    if (!suggested) return;
    const local = toRiyadhInput(suggested);
    setEnd(local);
    runPlan(local);
  }

  const hasPlan = Boolean(plan) || (Boolean(saved) && !dirty);
  const planError = planner.isError && !hasCode(planner.error, "window_too_small") ? planner.error : null;

  return (
    <StepFrame
      n={4}
      title={s.title}
      description={s.description}
      testId="step-schedule"
      onBack={onBack}
      next={<NextButton disabled={!hasPlan || dirty || planner.isPending} onClick={onNext} testId="wizard-next" />}
    >
      <Panel title={s.title}>
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={s.windowStart} hint={s.tzHint}>
              {(id) => <Input id={id} type="datetime-local" value={start} onChange={(e) => touch(setStart)(e.target.value)} className="tabular" dir="ltr" />}
            </Field>
            <Field label={s.windowEnd} hint={s.tzHint}>
              {(id) => <Input id={id} type="datetime-local" value={end} onChange={(e) => touch(setEnd)(e.target.value)} className="tabular" dir="ltr" />}
            </Field>
          </div>

          <div className="flex flex-col gap-1.5">
            <span id="days-label" className="text-sm font-medium">
              {s.days}
            </span>
            <div role="group" aria-labelledby="days-label" className="flex flex-wrap gap-1.5">
              {WEEK.map((d) => {
                const on = days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => touch(setDays)(on ? days.filter((x) => x !== d) : [...days, d])}
                    className={cn(
                      "h-8 rounded-sm border px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "border-primary bg-brand-soft font-medium text-brand" : "bg-card text-muted-foreground hover:bg-surface-2",
                    )}
                  >
                    {ar.weekdays[d]}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={s.hoursStart}>
              {(id) => <Input id={id} type="time" value={hStart} onChange={(e) => touch(setHStart)(e.target.value)} className="tabular" dir="ltr" />}
            </Field>
            <Field label={s.hoursEnd}>
              {(id) => <Input id={id} type="time" value={hEnd} onChange={(e) => touch(setHEnd)(e.target.value)} className="tabular" dir="ltr" />}
            </Field>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{s.accounts}</legend>
            <p className="text-meta text-muted-foreground">{s.accountsHint}</p>
            {accounts.length === 0 ? <p className="text-sm text-warn">{s.noAccounts}</p> : null}
            <ul className="flex flex-col gap-2">
              {accounts.map((acc) => {
                const ok = acc.status === "connected";
                const checked = ok && picked.includes(acc.id);
                const cbId = `acc-${acc.id}`;
                return (
                  <li key={acc.id} className={cn("flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2", !ok && "opacity-70")} data-account={acc.id}>
                    <Checkbox
                      id={cbId}
                      checked={checked}
                      disabled={!ok}
                      onCheckedChange={(v) => touch(setPicked)(v === true ? [...picked, acc.id] : picked.filter((x) => x !== acc.id))}
                    />
                    <label htmlFor={cbId} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      <span className="font-medium">
                        <Ltr>{acc.label}</Ltr>
                      </span>
                      {acc.phone_e164 ? <Ltr className="text-muted-foreground tabular">{acc.phone_e164}</Ltr> : null}
                      <WaStatusDot status={acc.status} />
                    </label>
                    <span className="text-meta text-muted-foreground tabular">{s.capToday(acc.sends_today, acc.cap_today)}</span>
                  </li>
                );
              })}
            </ul>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field label={s.dailyCap} hint={s.dailyCapHint}>
              {(id) => <Input id={id} type="number" min={1} inputMode="numeric" value={dailyCap} onChange={(e) => touch(setDailyCap)(e.target.value)} className="tabular" />}
            </Field>
            <Field label={s.minGap}>
              {(id) => <Input id={id} type="number" min={0} inputMode="numeric" value={minGap} onChange={(e) => touch(setMinGap)(e.target.value)} className="tabular" />}
            </Field>
            <Field label={s.jitter}>
              {(id) => <Input id={id} type="number" min={0} max={100} inputMode="numeric" value={jitter} onChange={(e) => touch(setJitter)(e.target.value)} className="tabular" />}
            </Field>
            <Field label={s.dedupe}>
              {(id) => <Input id={id} type="number" min={0} inputMode="numeric" value={dedupe} onChange={(e) => touch(setDedupe)(e.target.value)} className="tabular" />}
            </Field>
          </div>
          <label className="flex items-center gap-3">
            <Switch checked={noLinks} onCheckedChange={touch(setNoLinks)} />
            <span className="text-sm font-medium">{s.noLinks}</span>
          </label>

          <InlineError error={formError} />
          <div>
            <Button type="button" onClick={() => runPlan()} disabled={planner.isPending} data-testid="run-plan">
              <CalendarClock aria-hidden />
              {planner.isPending ? s.planning : plan || saved ? s.replan : s.plan}
            </Button>
          </div>
        </div>
      </Panel>

      {tooSmall ? (
        <Notice
          tone="warn"
          testId="window-too-small"
          icon={<TriangleAlert className="size-5 text-warn" aria-hidden />}
          title={s.tooSmallTitle}
          actions={
            tooSmall.suggested_window_end ? (
              <Button type="button" size="sm" onClick={applySuggestion} disabled={planner.isPending}>
                {s.apply}
              </Button>
            ) : null
          }
        >
          <p>{s.tooSmall(Number(tooSmall.needed ?? 0), Number(tooSmall.capacity ?? 0)).replace(/\d+/g, (d) => formatNumber(Number(d)))}</p>
          <p className="font-medium text-foreground">
            {tooSmall.suggested_window_end ? s.suggested(formatDateTime(tooSmall.suggested_window_end)) : s.noSuggestion}
          </p>
        </Notice>
      ) : null}
      <InlineError error={planError} />

      {plan || (saved && !tooSmall) ? <PlanVerdict plan={plan} summary={saved} accounts={accounts} /> : null}
      {plan ? <PlanChart plan={plan} /> : null}
      {dirty && (plan || saved) ? <p className="text-sm text-warn">{s.needPlan}</p> : null}
    </StepFrame>
  );
}
