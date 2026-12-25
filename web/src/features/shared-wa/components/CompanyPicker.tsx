import { Building, Check, ChevronsUpDown, X } from "lucide-react";
import { useState } from "react";

import { ClassBadge } from "@/components/ClassBadge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCompanyContacts, useCompanySearch } from "@/features/shared-wa/api";
import { SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import { useDebouncedValue } from "@/lib/hooks";
import { cn } from "@/lib/utils";

export interface PickedCompany {
  id: string;
  name: string;
  city?: string | null;
  audit_class?: string | null;
}

interface CompanyPickerProps {
  value: PickedCompany | null;
  onChange: (company: PickedCompany | null) => void;
  id?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
}

/** Combobox over GET /api/search?kinds=companies (server FTS with Arabic normalisation, 200 ms debounce). */
export function CompanyPicker({ value, onChange, id, label = wa.picker.company, placeholder = wa.picker.companyPlaceholder, disabled, className, testId }: CompanyPickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const term = useDebouncedValue(q, 200);
  const search = useCompanySearch(term);
  const items = search.data ?? [];

  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={value ? `${label}: ${value.name}` : label}
            disabled={disabled}
            data-testid={testId}
            className="min-w-0 flex-1 justify-between font-normal"
          >
            <span className={cn("flex min-w-0 items-center gap-2 truncate", !value && "text-muted-foreground")}>
              <Building className="size-4 shrink-0" aria-hidden />
              <span className="truncate" dir="auto">
                {value ? value.name : placeholder}
              </span>
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={q} onValueChange={setQ} placeholder={placeholder} aria-label={label} />
            <CommandList>
              <CommandEmpty>
                {term.trim().length < 2 ? wa.picker.typeToSearch : search.isFetching ? wa.picker.searching : wa.picker.noMatches}
              </CommandEmpty>
              {items.length > 0 ? (
                <CommandGroup>
                  {items.map((c) => (
                    <CommandItem
                      key={c.id}
                      value={c.id}
                      onSelect={() => {
                        onChange({ id: c.id, name: c.name, city: c.city, audit_class: c.audit_class });
                        setOpen(false);
                      }}
                    >
                      <Check className={cn("size-4", value?.id === c.id ? "opacity-100" : "opacity-0")} aria-hidden />
                      <span className="min-w-0 flex-1 truncate" dir="auto">
                        {c.name}
                      </span>
                      {c.city ? <span className="text-meta text-muted-foreground">{c.city}</span> : null}
                      <ClassBadge value={c.audit_class} />
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && !disabled ? (
        <Button type="button" variant="ghost" size="icon-sm" aria-label={wa.common.clear} onClick={() => onChange(null)}>
          <X aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

/** Contact select for one company (null = the company's main contact, chosen by the server). */
export function ContactSelect({
  companyId,
  value,
  onChange,
  id,
  className,
  testId,
  noneLabel = wa.picker.contactAuto,
}: {
  companyId: string | null | undefined;
  /** Label of the "no contact" entry (default: the company's main contact). */
  noneLabel?: string;
  value: string | null;
  onChange: (id: string | null) => void;
  id?: string;
  className?: string;
  testId?: string;
}) {
  const contacts = useCompanyContacts(companyId);
  return (
    <SimpleSelect
      id={id}
      label={wa.picker.contact}
      value={value}
      onChange={onChange}
      noneLabel={noneLabel}
      disabled={!companyId}
      className={className}
      testId={testId}
      options={(contacts.data ?? []).map((c) => ({ value: c.id, label: c.role ? `${c.full_name} — ${c.role}` : c.full_name }))}
    />
  );
}
