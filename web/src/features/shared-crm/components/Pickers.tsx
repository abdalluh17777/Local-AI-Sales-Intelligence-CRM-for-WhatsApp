// Searchable comboboxes for linking records: CompanyPicker, ContactPicker, DealPicker, UserPicker.
// Search is server-side (list endpoints with `q`), debounced 200 ms; the current value's label is fetched when
// the caller does not pass it.

import { Check, ChevronsUpDown, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ClassBadge } from "@/components/ClassBadge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCompanies, useCompany } from "@/features/companies/api";
import { useContact, useContacts } from "@/features/contacts/api";
import { useDeal, useDeals } from "@/features/deals/api";
import { useUserOptions } from "@/features/shared-crm/api";
import { crm } from "@/features/shared-crm/i18n";
import { useDebouncedValue } from "@/lib/hooks";
import { matchesQuery } from "@/lib/text";
import { cn } from "@/lib/utils";

export interface PickerOption {
  value: string;
  label: string;
  hint?: ReactNode;
  badge?: ReactNode;
}

interface ShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: string | null;
  label: string | null;
  options: PickerOption[];
  loading?: boolean;
  query: string;
  onQueryChange: (q: string) => void;
  onSelect: (option: PickerOption | null) => void;
  placeholder: string;
  searchPlaceholder: string;
  ariaLabel: string;
  allowClear?: boolean;
  id?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
}

function PickerShell({
  open,
  onOpenChange: setOpen,
  value,
  label,
  options,
  loading,
  query,
  onQueryChange,
  onSelect,
  placeholder,
  searchPlaceholder,
  ariaLabel,
  allowClear = true,
  id,
  disabled,
  className,
  testId,
}: ShellProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) onQueryChange("");
        }}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={label ? `${ariaLabel}: ${label}` : ariaLabel}
            disabled={disabled}
            data-testid={testId}
            className="h-9 min-w-0 flex-1 justify-between font-normal"
          >
            <span className={cn("truncate", !label && "text-muted-foreground")} dir="auto">
              {label ?? placeholder}
            </span>
            <ChevronsUpDown className="size-4 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-72 p-0">
          <Command shouldFilter={false}>
            <CommandInput
              value={query}
              onValueChange={onQueryChange}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
            <CommandList className="max-h-72">
              <CommandEmpty>{loading ? crm.common.loading : crm.common.noResults}</CommandEmpty>
              <CommandGroup>
                {options.map((o) => (
                  <CommandItem
                    key={o.value}
                    value={o.value}
                    onSelect={() => {
                      onSelect(o);
                      setOpen(false);
                      onQueryChange("");
                    }}
                  >
                    <Check className={cn("size-4", o.value === value ? "opacity-100" : "opacity-0")} aria-hidden />
                    {o.badge}
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {o.label}
                    </span>
                    {o.hint ? <span className="truncate text-meta text-muted-foreground">{o.hint}</span> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {allowClear && value ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => onSelect(null)}
          aria-label={crm.pickers.clear}
          disabled={disabled}
        >
          <X aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

interface PickerProps {
  value: string | null | undefined;
  /** Label of the current value if the caller knows it (otherwise it is fetched). */
  valueLabel?: string | null;
  onChange: (id: string | null, label: string | null) => void;
  id?: string;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
  ariaLabel?: string;
  /** Text shown when nothing is chosen (defaults per picker; UserPicker: «غير مسند»). */
  placeholder?: string;
  testId?: string;
}

export function CompanyPicker({ value, valueLabel, onChange, ariaLabel, ...rest }: PickerProps) {
  const [query, setQuery] = useState("");
  const q = useDebouncedValue(query, 200);
  const [open, setOpen] = useState(false);
  const list = useCompanies({ q: q || undefined, page_size: 20, sort: q ? undefined : "name" }, open);
  const current = useCompany(value && !valueLabel ? value : undefined);
  const options: PickerOption[] = (list.data?.items ?? []).map((c) => ({
    value: c.id,
    label: c.name,
    hint: c.city ?? undefined,
    badge: <ClassBadge value={c.audit_class} className="h-5 w-8" />,
  }));
  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      value={value ?? null}
      label={value ? (valueLabel ?? current.data?.name ?? null) : null}
      options={options}
      loading={list.isFetching}
      query={query}
      onQueryChange={setQuery}
      onSelect={(o) => onChange(o?.value ?? null, o?.label ?? null)}
      placeholder={crm.pickers.company}
      searchPlaceholder={crm.pickers.searchCompanies}
      ariaLabel={ariaLabel ?? crm.common.company}
      {...rest}
    />
  );
}

export function ContactPicker({
  value,
  valueLabel,
  onChange,
  companyId,
  ariaLabel,
  ...rest
}: PickerProps & { companyId?: string | null }) {
  const [query, setQuery] = useState("");
  const q = useDebouncedValue(query, 200);
  const [open, setOpen] = useState(false);
  const list = useContacts({ q: q || undefined, company_id: companyId ?? undefined, page_size: 20 }, open);
  const current = useContact(value && !valueLabel ? value : undefined);
  const options: PickerOption[] = (list.data?.items ?? []).map((c) => ({
    value: c.id,
    label: c.full_name,
    hint: [c.role, companyId ? null : c.company_name].filter(Boolean).join(" · ") || undefined,
  }));
  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      value={value ?? null}
      label={value ? (valueLabel ?? current.data?.full_name ?? null) : null}
      options={options}
      loading={list.isFetching}
      query={query}
      onQueryChange={setQuery}
      onSelect={(o) => onChange(o?.value ?? null, o?.label ?? null)}
      placeholder={crm.pickers.contact}
      searchPlaceholder={crm.pickers.searchContacts}
      ariaLabel={ariaLabel ?? crm.common.contact}
      {...rest}
    />
  );
}

export function DealPicker({
  value,
  valueLabel,
  onChange,
  companyId,
  ariaLabel,
  ...rest
}: PickerProps & { companyId?: string | null }) {
  const [query, setQuery] = useState("");
  const q = useDebouncedValue(query, 200);
  const [open, setOpen] = useState(false);
  const list = useDeals({ q: q || undefined, company_id: companyId ?? undefined, page_size: 20 }, open);
  const current = useDeal(value && !valueLabel ? value : undefined);
  const options: PickerOption[] = (list.data?.items ?? []).map((d) => ({
    value: d.id,
    label: d.title,
    hint: companyId ? (d.stage_name ?? undefined) : (d.company_name ?? undefined),
  }));
  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      value={value ?? null}
      label={value ? (valueLabel ?? current.data?.title ?? null) : null}
      options={options}
      loading={list.isFetching}
      query={query}
      onQueryChange={setQuery}
      onSelect={(o) => onChange(o?.value ?? null, o?.label ?? null)}
      placeholder={crm.pickers.deal}
      searchPlaceholder={crm.pickers.searchDeals}
      ariaLabel={ariaLabel ?? crm.common.deal}
      {...rest}
    />
  );
}

/** Users (owners, assignees). Operators only see themselves (GET /api/users is admin-only). */
export function UserPicker({ value, valueLabel, onChange, ariaLabel, ...rest }: PickerProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const users = useUserOptions();
  const all = users.data ?? [];
  const options: PickerOption[] = all
    .filter((u) => !query || matchesQuery(`${u.name} ${u.email}`, query))
    .map((u) => ({ value: u.id, label: u.name }));
  const label = value ? (valueLabel ?? all.find((u) => u.id === value)?.name ?? null) : null;
  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      value={value ?? null}
      label={label}
      options={options}
      loading={users.isFetching}
      query={query}
      onQueryChange={setQuery}
      onSelect={(o) => onChange(o?.value ?? null, o?.label ?? null)}
      placeholder={crm.common.unassigned}
      searchPlaceholder={crm.pickers.searchUsers}
      ariaLabel={ariaLabel ?? crm.common.owner}
      {...rest}
    />
  );
}
