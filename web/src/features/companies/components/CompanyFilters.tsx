import { Archive, Search, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { useCompanyCities, type CompanyFilter } from "@/features/companies/api";
import { activeFilterCount } from "@/features/companies/filters";
import { companiesText } from "@/features/companies/i18n";
import { useTags, useUserOptions } from "@/features/shared-crm/api";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { MultiSelect } from "@/features/shared-crm/components/MultiSelect";
import { crm } from "@/features/shared-crm/i18n";
import { useDebouncedValue } from "@/lib/hooks";

const f = companiesText.filters;
const CLASSES = ["A1", "A2", "B", "C", "E", "X"];
const STAGES = ["lead", "contacted", "qualified", "opportunity", "customer", "lost", "excluded"];

/** Filter bar of the companies grid (every change goes to the URL through `onChange`) and of the campaign audience
 *  picker (local state). */
export function CompanyFilters({
  filter,
  onChange,
  trailing,
  hideArchived = false,
}: {
  filter: CompanyFilter;
  onChange: (f: CompanyFilter) => void;
  /** Extra controls at the end of the same row (the column chooser). */
  trailing?: ReactNode;
  /** No «المؤرشفة» toggle (the campaign audience lists active companies only). */
  hideArchived?: boolean;
}) {
  const cities = useCompanyCities();
  const tags = useTags();
  const users = useUserOptions();
  const [text, setText] = useState(filter.q ?? "");
  const [lastQ, setLastQ] = useState(filter.q ?? "");
  const [score, setScore] = useState(filter.min_score !== undefined ? String(filter.min_score) : "");
  const [lastScore, setLastScore] = useState(filter.min_score);
  const debounced = useDebouncedValue(text, 300);
  const debouncedScore = useDebouncedValue(score, 400);

  // A view or a link changed the URL: show its values in the inputs.
  if ((filter.q ?? "") !== lastQ) {
    setLastQ(filter.q ?? "");
    setText(filter.q ?? "");
  }
  if (filter.min_score !== lastScore) {
    setLastScore(filter.min_score);
    setScore(filter.min_score !== undefined ? String(filter.min_score) : "");
  }

  useEffect(() => {
    const q = debounced.trim() || undefined;
    if (q !== filter.q) onChange({ ...filter, q });
    // Only the debounced text drives this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  useEffect(() => {
    const n = debouncedScore.trim() === "" ? undefined : Number(debouncedScore);
    if (n !== undefined && Number.isNaN(n)) return;
    if (n !== filter.min_score) onChange({ ...filter, min_score: n });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedScore]);

  const set = (patch: Partial<CompanyFilter>) => onChange({ ...filter, ...patch });

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="company-filters">
      <div className="relative w-full sm:w-56">
        <Search
          className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          data-page-search
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={companiesText.searchPlaceholder}
          aria-label={companiesText.searchLabel}
          className="h-8 ps-8 bidi-auto"
        />
      </div>
      <MultiSelect
        label={f.class}
        testId="filter-class"
        options={CLASSES.map((c) => ({ value: c, label: c }))}
        value={filter.audit_class ?? []}
        onChange={(v) => set({ audit_class: v })}
      />
      <MultiSelect
        label={f.city}
        testId="filter-city"
        searchable
        options={(cities.data ?? []).map((c) => ({ value: c.city, label: c.city, hint: String(c.count) }))}
        value={filter.city ?? []}
        onChange={(v) => set({ city: v })}
      />
      <MultiSelect
        label={f.stage}
        testId="filter-stage"
        options={STAGES.map((s) => ({ value: s, label: crm.lifecycle[s] ?? s }))}
        value={filter.lifecycle_stage ?? []}
        onChange={(v) => set({ lifecycle_stage: v })}
      />
      <MultiSelect
        label={f.tags}
        testId="filter-tags"
        searchable
        options={(tags.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
        value={filter.tag ?? []}
        onChange={(v) => set({ tag: v })}
      />
      <SimpleSelect
        size="sm"
        className="h-8 w-36"
        label={f.owner}
        value={filter.owner_user_id ?? null}
        onChange={(v) => set({ owner_user_id: v ?? undefined })}
        noneLabel={f.ownerAll}
        options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
      />
      <SimpleSelect
        size="sm"
        className="h-8 w-36"
        label={f.verified}
        value={filter.has_verified_mobile === undefined ? null : String(filter.has_verified_mobile)}
        onChange={(v) => set({ has_verified_mobile: v === null ? undefined : v === "true" })}
        noneLabel={`${f.verified}: ${f.verifiedAll}`}
        options={[
          { value: "true", label: f.verifiedYes },
          { value: "false", label: f.verifiedNo },
        ]}
      />
      <label className="flex h-8 items-center gap-1.5 rounded-md border border-input px-2 text-sm">
        <span className="whitespace-nowrap text-muted-foreground">{f.minScore}</span>
        <input
          type="number"
          min={0}
          max={100}
          value={score}
          onChange={(e) => setScore(e.target.value)}
          aria-label={f.minScore}
          className="w-14 bg-transparent text-end outline-none tabular"
        />
      </label>
      {hideArchived ? null : (
        <Toggle
          size="sm"
          variant="outline"
          pressed={Boolean(filter.is_archived)}
          onPressedChange={(p) => set({ is_archived: p || undefined })}
          aria-label={f.archived}
          className="h-8"
        >
          <Archive aria-hidden />
          {f.archived}
        </Toggle>
      )}
      {activeFilterCount(filter) > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setText("");
            setScore("");
            onChange({});
          }}
        >
          <X aria-hidden />
          {f.clear}
        </Button>
      ) : null}
      {trailing}
    </div>
  );
}
