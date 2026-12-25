// Filter bar of the tasks screen; every value lives in the URL (useTaskUrlState).

import { AlarmClock, Search, UserRound, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { useUserOptions } from "@/features/shared-crm/api";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { MultiSelect } from "@/features/shared-crm/components/MultiSelect";
import { CompanyPicker } from "@/features/shared-crm/components/Pickers";
import { crm } from "@/features/shared-crm/i18n";
import { CLEAR_FILTERS, hasActiveFilters, KIND_OPTIONS, STATUS_OPTIONS, statusParam } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import type { TaskUrlApi } from "@/features/tasks/useTaskUrlState";
import { cn } from "@/lib/utils";

interface TaskFiltersProps {
  state: TaskUrlApi;
  me: { id: string; name: string } | null;
  className?: string;
}

export function TaskFilters({ state, me, className }: TaskFiltersProps) {
  const { filters: f, view, update } = state;
  const users = useUserOptions();
  const userOptions = (users.data ?? []).map((u) => ({ value: u.id, label: u.name }));
  // A filter on a user missing from the list (inactive, or an operator's view) still shows a readable value.
  if (f.assignee && !userOptions.some((o) => o.value === f.assignee)) {
    userOptions.push({ value: f.assignee, label: f.assignee === me?.id ? me.name : f.assignee });
  }

  return (
    <div role="search" aria-label={tx.filters.label} className={cn("flex flex-wrap items-center gap-2", className)}>
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          type="search"
          value={f.q}
          onChange={(e) => update({ q: e.target.value }, { replace: true })}
          aria-label={tx.filters.search}
          placeholder={tx.filters.searchPlaceholder}
          data-page-search
          className="h-8 ps-8 bidi-auto"
          dir="auto"
        />
      </div>
      {me ? (
        <Toggle
          variant="outline"
          size="sm"
          pressed={f.assignee === me.id}
          onPressedChange={(on) => update({ assignee: on ? me.id : null })}
          className="data-[state=on]:border-brand/50 data-[state=on]:bg-brand-soft"
        >
          <UserRound aria-hidden />
          {tx.filters.mine}
        </Toggle>
      ) : null}
      <SimpleSelect
        size="sm"
        className="w-auto min-w-36"
        label={tx.filters.assignee}
        value={f.assignee}
        onChange={(id) => update({ assignee: id })}
        options={userOptions}
        noneLabel={`${tx.filters.assignee}: ${crm.common.all}`}
        testId="filter-assignee"
      />
      {view === "board" ? null : (
        <MultiSelect
          label={tx.filters.status}
          options={STATUS_OPTIONS}
          // The week shows open and done tasks until a status is chosen explicitly.
          value={view === "week" && !f.statusExplicit ? [] : f.status}
          onChange={(v) => update({ status: statusParam(v) })}
          testId="filter-status"
        />
      )}
      <MultiSelect label={tx.filters.kind} options={KIND_OPTIONS} value={f.kind} onChange={(v) => update({ kind: v })} testId="filter-kind" />
      <CompanyPicker
        value={f.company}
        onChange={(id) => update({ company: id })}
        ariaLabel={tx.filters.company}
        placeholder={`${tx.filters.company}: ${crm.common.all}`}
        className="w-56"
        testId="filter-company"
      />
      <Toggle
        variant="outline"
        size="sm"
        pressed={f.overdue}
        onPressedChange={(on) => update({ overdue: on ? "1" : null })}
        className="data-[state=on]:border-bad/40 data-[state=on]:bg-bad-soft data-[state=on]:text-bad"
      >
        <AlarmClock aria-hidden />
        {tx.filters.overdue}
      </Toggle>
      {hasActiveFilters(f) ? (
        <Button variant="ghost" size="sm" onClick={() => update(CLEAR_FILTERS)}>
          <X aria-hidden />
          {tx.filters.clear}
        </Button>
      ) : null}
    </div>
  );
}
