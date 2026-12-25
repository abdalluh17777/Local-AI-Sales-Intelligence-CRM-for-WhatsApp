import { Check, ChevronDown, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Option } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import { cn } from "@/lib/utils";

interface MultiSelectProps {
  label: string;
  options: (Option & { hint?: string })[];
  value: string[];
  onChange: (value: string[]) => void;
  /** Show a search box when there are many options. */
  searchable?: boolean;
  className?: string;
  testId?: string;
}

/** Filter button with a checklist popover: "التصنيف: A1، A2". */
export function MultiSelect({ label, options, value, onChange, searchable, className, testId }: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const selected = options.filter((o) => value.includes(o.value));
  const summary =
    selected.length === 0
      ? null
      : selected.length <= 2
        ? selected.map((o) => o.label).join("، ")
        : crm.common.selected(selected.length);

  function toggle(v: string) {
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-testid={testId}
          aria-label={summary ? `${label}: ${summary}` : label}
          className={cn(
            "max-w-64 justify-between gap-1.5",
            selected.length && "border-brand/50 bg-brand-soft",
            className,
          )}
        >
          <span className="truncate">
            {label}
            {summary ? <span className="font-normal text-muted-foreground">: {summary}</span> : null}
          </span>
          <ChevronDown className="size-4 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command>
          {searchable ? <CommandInput placeholder={crm.common.searchPlaceholder} /> : null}
          <CommandList className="max-h-72">
            <CommandEmpty>{crm.common.noResults}</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const on = value.includes(o.value);
                return (
                  <CommandItem
                    key={o.value}
                    value={`${o.label} ${o.value}`}
                    onSelect={() => toggle(o.value)}
                    aria-selected={on}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
                        on && "border-primary bg-primary text-primary-foreground",
                      )}
                    >
                      {on ? <Check className="size-3" /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {o.label}
                    </span>
                    {o.hint ? <span className="text-meta text-muted-foreground tabular">{o.hint}</span> : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        {value.length ? (
          <div className="border-t p-1">
            <Button variant="ghost" size="sm" className="w-full" onClick={() => onChange([])}>
              <X aria-hidden />
              {crm.common.clear}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
