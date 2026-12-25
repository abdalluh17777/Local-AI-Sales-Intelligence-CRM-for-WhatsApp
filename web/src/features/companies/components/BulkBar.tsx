import { Archive, ArchiveRestore, Download, Flag, Megaphone, Tag, Tags, UserRound, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBulkCompanies } from "@/features/companies/api";
import { downloadCompaniesCsv } from "@/features/companies/csv";
import { companiesText } from "@/features/companies/i18n";
import { useTags, useUserOptions } from "@/features/shared-crm/api";
import { crm } from "@/features/shared-crm/i18n";
import type { BulkAction, Company } from "@/features/shared-crm/types";
import { formatNumber } from "@/lib/format";

const t = companiesText.bulk;
const STAGES = ["lead", "contacted", "qualified", "opportunity", "customer", "lost", "excluded"];

function PickAction({
  label,
  icon,
  placeholder,
  options,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  placeholder: string;
  options: { value: string; label: string }[];
  onPick: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          {icon}
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-60 p-0">
        <Command>
          <CommandInput placeholder={placeholder} aria-label={placeholder} />
          <CommandList className="max-h-64">
            <CommandEmpty>{crm.common.noResults}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem
                  key={o.value}
                  value={`${o.label} ${o.value}`}
                  onSelect={() => {
                    setOpen(false);
                    onPick(o.value);
                  }}
                >
                  <span dir="auto">{o.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Bulk-action bar that slides up at the bottom of the grid when rows are selected (DESIGN 2, 5). */
export function BulkBar({
  selected,
  onClear,
  archivedView,
}: {
  selected: Company[];
  onClear: () => void;
  archivedView: boolean;
}) {
  const navigate = useNavigate();
  const bulk = useBulkCompanies();
  const tags = useTags();
  const users = useUserOptions();
  const [archiving, setArchiving] = useState(false);
  const ids = selected.map((c) => c.id);
  const tagOptions = (tags.data ?? []).map((tg) => ({ value: tg.id, label: tg.name }));

  function run(action: BulkAction, value?: string | null) {
    bulk.mutate(
      { ids, action, value: value ?? null },
      { onSuccess: (res) => toast.success(t.done(res?.changed ?? ids.length)) },
    );
  }

  return (
    <div
      role="region"
      aria-label={t.bar}
      data-testid="bulk-bar"
      className="sticky bottom-4 z-30 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 shadow-pop motion-safe:animate-in motion-safe:slide-in-from-bottom-4"
    >
      <span className="px-1 text-sm font-semibold tabular">
        {crm.common.selected(ids.length).replace(/\d+/, (d) => formatNumber(Number(d)))}
      </span>
      <PickAction
        label={t.tag}
        icon={<Tag aria-hidden />}
        placeholder={t.chooseTag}
        options={tagOptions}
        onPick={(v) => run("tag", v)}
      />
      <PickAction
        label={t.untag}
        icon={<Tags aria-hidden />}
        placeholder={t.chooseTag}
        options={tagOptions}
        onPick={(v) => run("untag", v)}
      />
      <PickAction
        label={t.owner}
        icon={<UserRound aria-hidden />}
        placeholder={t.chooseOwner}
        options={[
          { value: "__none", label: crm.common.unassigned },
          ...(users.data ?? []).map((u) => ({ value: u.id, label: u.name })),
        ]}
        onPick={(v) => run("assign_owner", v === "__none" ? null : v)}
      />
      <PickAction
        label={t.stage}
        icon={<Flag aria-hidden />}
        placeholder={t.chooseStage}
        options={STAGES.map((s) => ({ value: s, label: crm.lifecycle[s] ?? s }))}
        onPick={(v) => run("set_lifecycle", v)}
      />
      {archivedView ? (
        <Button variant="outline" size="sm" onClick={() => run("unarchive")}>
          <ArchiveRestore aria-hidden />
          {t.unarchive}
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setArchiving(true)}>
          <Archive aria-hidden />
          {t.archive}
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => void navigate(`/campaigns/new?company_ids=${ids.map(encodeURIComponent).join(",")}`)}
      >
        <Megaphone aria-hidden />
        {t.campaign}
      </Button>
      <Button variant="outline" size="sm" onClick={() => downloadCompaniesCsv(selected)}>
        <Download aria-hidden />
        {t.export}
      </Button>
      <Button variant="ghost" size="icon-sm" onClick={onClear} aria-label={crm.common.clearSelection}>
        <X aria-hidden />
      </Button>
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title={t.archive}
        description={t.archiveQuestion(ids.length)}
        confirmLabel={t.archive}
        onConfirm={() =>
          bulk.mutateAsync({ ids, action: "archive" }).then((res) => {
            toast.success(t.done(res?.changed ?? ids.length));
            onClear();
          })
        }
      />
    </div>
  );
}
