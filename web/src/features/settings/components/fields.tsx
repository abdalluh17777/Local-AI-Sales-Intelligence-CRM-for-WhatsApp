import type { ReactNode } from "react";
import type { Control, FieldPath, FieldValues } from "react-hook-form";

import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

interface BaseFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  description?: ReactNode;
  className?: string;
}

/** Number input bound to a numeric form value (empty → NaN, which the zod schema rejects with an Arabic message). */
export function NumberField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  className,
  step = 1,
  min,
  max,
}: BaseFieldProps<T> & { step?: number; min?: number; max?: number }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className={className}>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              type="number"
              inputMode={step < 1 ? "decimal" : "numeric"}
              step={step}
              min={min}
              max={max}
              name={field.name}
              ref={field.ref}
              onBlur={field.onBlur}
              value={typeof field.value === "number" && Number.isFinite(field.value) ? field.value : ""}
              onChange={(e) => field.onChange(e.target.value === "" ? Number.NaN : e.target.valueAsNumber)}
              className="tabular"
            />
          </FormControl>
          {description ? <FormDescription>{description}</FormDescription> : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** Switch with its label on the start side and an optional description, as one row. */
export function SwitchField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  className,
  tone,
}: BaseFieldProps<T> & { tone?: "danger" }) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem
          className={cn(
            "flex flex-row items-center justify-between gap-4 rounded-lg border p-3",
            tone === "danger" && field.value && "border-bad/40 bg-bad-soft",
            className,
          )}
        >
          <div className="flex flex-col gap-0.5">
            <FormLabel>{label}</FormLabel>
            {description ? <FormDescription>{description}</FormDescription> : null}
          </div>
          <FormControl>
            <Switch
              checked={Boolean(field.value)}
              onCheckedChange={field.onChange}
              onBlur={field.onBlur}
              ref={field.ref}
              name={field.name}
              className={tone === "danger" ? "data-[state=checked]:bg-bad" : undefined}
            />
          </FormControl>
        </FormItem>
      )}
    />
  );
}
