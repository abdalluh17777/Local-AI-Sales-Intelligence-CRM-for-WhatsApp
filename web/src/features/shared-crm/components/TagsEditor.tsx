import { Plus, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCreateTag, useTags } from "@/features/shared-crm/api";
import { TagChip } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { TagBrief } from "@/features/shared-crm/types";
import { matchesQuery } from "@/lib/text";
import { cn } from "@/lib/utils";

interface TagsEditorProps {
  value: TagBrief[];
  /** Called with the tag to add (already existing or just created). */
  onAdd: (tag: TagBrief) => void;
  onRemove: (tag: TagBrief) => void;
  disabled?: boolean;
  /** Allow creating a new tag from the search text (default true). */
  allowCreate?: boolean;
  className?: string;
  label?: string;
}

/** Tag chips with remove buttons and an "إضافة وسم" popover that searches existing tags or creates one. */
export function TagsEditor({
  value,
  onAdd,
  onRemove,
  disabled,
  allowCreate = true,
  className,
  label = crm.tags.add,
}: TagsEditorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const tags = useTags();
  const create = useCreateTag();
  const chosen = new Set(value.map((t) => t.id));
  const available = (tags.data ?? []).filter((t) => !chosen.has(t.id) && (!query || matchesQuery(t.name, query)));
  const exact = (tags.data ?? []).some((t) => t.name.trim() === query.trim());

  function pick(tag: TagBrief) {
    onAdd(tag);
    setOpen(false);
    setQuery("");
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {value.map((t) => (
        <TagChip key={t.id} name={t.name} color={t.color}>
          {!disabled ? (
            <button
              type="button"
              onClick={() => onRemove(t)}
              aria-label={crm.tags.remove(t.name)}
              className="-me-0.5 rounded-xs p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
            >
              <X className="size-3" aria-hidden />
            </button>
          ) : null}
        </TagChip>
      ))}
      {!disabled ? (
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) setQuery("");
          }}
        >
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" aria-label={label}>
              <Plus aria-hidden />
              {value.length ? null : label}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-0">
            <Command shouldFilter={false}>
              <CommandInput
                value={query}
                onValueChange={setQuery}
                placeholder={crm.tags.search}
                aria-label={crm.tags.search}
              />
              <CommandList className="max-h-64">
                <CommandEmpty>{tags.isPending ? crm.common.loading : crm.tags.empty}</CommandEmpty>
                <CommandGroup>
                  {available.map((t) => (
                    <CommandItem key={t.id} value={t.id} onSelect={() => pick(t)}>
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ background: t.color || "var(--text-3)" }}
                      />
                      <span dir="auto" className="flex-1 truncate">
                        {t.name}
                      </span>
                    </CommandItem>
                  ))}
                  {allowCreate && query.trim() && !exact ? (
                    <CommandItem
                      value={`__create__${query}`}
                      disabled={create.isPending}
                      onSelect={() =>
                        create.mutate(
                          { name: query.trim() },
                          { onSuccess: (tag) => pick({ id: tag.id, name: tag.name, color: tag.color }) },
                        )
                      }
                    >
                      <Plus className="size-4" aria-hidden />
                      {crm.tags.create(query.trim())}
                    </CommandItem>
                  ) : null}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
