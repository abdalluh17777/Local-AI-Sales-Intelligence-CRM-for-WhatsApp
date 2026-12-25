import { Ban } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PALETTE, tt } from "@/features/settings/tags/i18n";
import { useCreateTag, useUpdateTag } from "@/features/shared-crm/api";
import { Field, TagChip } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Tag } from "@/features/shared-crm/types";
import { cn } from "@/lib/utils";

const HEX = /^#[0-9a-f]{6}$/i;

function Swatch({
  name,
  checked,
  color,
  label,
  onSelect,
}: {
  name: string;
  checked: boolean;
  color: string | null;
  label: string;
  onSelect: () => void;
}) {
  return (
    <label className="relative inline-flex cursor-pointer" title={label}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} aria-label={label} className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0" />
      <span
        aria-hidden
        className={cn(
          "flex size-8 items-center justify-center rounded-full border transition-shadow",
          "peer-checked:ring-2 peer-checked:ring-foreground peer-checked:ring-offset-2 peer-checked:ring-offset-background",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2",
          !color && "bg-surface-2 text-muted-foreground",
        )}
        style={color ? { background: color } : undefined}
      >
        {!color ? <Ban className="size-4" /> : null}
      </span>
    </label>
  );
}

/** Create or edit a tag: name plus a colour (palette swatch, native colour input, or none). */
export function TagForm({ tag, onDone }: { tag: Tag | null; onDone: () => void }) {
  const create = useCreateTag();
  const update = useUpdateTag();
  const [name, setName] = useState(tag?.name ?? "");
  const [color, setColor] = useState<string | null>(tag ? (tag.color ?? null) : (PALETTE[0]?.value ?? null));
  const [tried, setTried] = useState(false);
  const groupName = useId();
  const customId = useId();
  const pending = create.isPending || update.isPending;
  const inPalette = PALETTE.some((p) => p.value.toLowerCase() === color?.toLowerCase());

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    const value = name.trim();
    if (!value) return;
    if (tag) {
      update.mutate(
        { id: tag.id, name: value, color },
        {
          onSuccess: () => {
            toast.success(tt.saved);
            onDone();
          },
        },
      );
    } else {
      create.mutate(
        { name: value, color },
        {
          onSuccess: () => {
            toast.success(tt.created);
            onDone();
          },
        },
      );
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="tag-form">
      <DialogHeader>
        <DialogTitle>{tag ? tt.editTag(tag.name) : tt.newTag}</DialogTitle>
        <DialogDescription>{tt.description}</DialogDescription>
      </DialogHeader>
      <Field label={tt.form.name} required error={tried && !name.trim() ? tt.form.nameRequired : undefined}>
        {(id) => <Input id={id} value={name} maxLength={100} autoFocus onChange={(e) => setName(e.target.value)} className="bidi-auto" />}
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{tt.form.color}</legend>
        <div className="flex flex-wrap items-center gap-3">
          {PALETTE.map((p) => (
            <Swatch
              key={p.value}
              name={groupName}
              color={p.value}
              label={p.label}
              checked={color?.toLowerCase() === p.value.toLowerCase()}
              onSelect={() => setColor(p.value)}
            />
          ))}
          <Swatch name={groupName} color={null} label={tt.noColor} checked={color === null} onSelect={() => setColor(null)} />
          <span className="flex items-center gap-2 border-s ps-3">
            <input
              id={customId}
              type="color"
              value={color && HEX.test(color) ? color : "#136b4e"}
              onChange={(e) => setColor(e.target.value)}
              className={cn(
                "h-8 w-10 cursor-pointer rounded-md border bg-transparent p-0.5",
                color && !inPalette && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
            />
            <label htmlFor={customId} className="text-sm">
              {tt.form.custom}
            </label>
          </span>
        </div>
      </fieldset>
      <div className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm">
        <span className="text-muted-foreground">{tt.form.preview}:</span>
        <TagChip name={name.trim() || tt.form.name} color={color} />
        {color ? <Ltr className="font-mono text-meta text-muted-foreground">{color}</Ltr> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? crm.common.saving : tag ? crm.common.save : tt.form.create}
        </Button>
      </DialogFooter>
    </form>
  );
}
