import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { ErrorState } from "@/components/ErrorState";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentUser } from "@/features/auth/api";
import { useSettings, useUpdateSetting } from "@/features/settings/api";
import { SwitchField } from "@/features/settings/components/fields";
import { InstallAppCard } from "@/features/settings/components/InstallAppCard";
import { AdminNotice, SettingsSection, SettingsSkeleton } from "@/features/settings/components/SettingsSection";
import { DEFAULT_BRAND, DEFAULT_BUSINESS_HOURS, TIME_ZONES, withDefaults } from "@/features/settings/defaults";
import type { BrandSettings, BusinessHours } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

// --- brand ----------------------------------------------------------------------------------------------------
const brandSchema = z.object({
  company: z.string().trim().max(200, ar.validation.maxLength(200)),
  sender_name: z.string().trim().max(200, ar.validation.maxLength(200)),
  signature: z.string().trim().max(2000, ar.validation.maxLength(2000)),
});

function BrandForm({ initial, readOnly }: { initial: BrandSettings; readOnly: boolean }) {
  const update = useUpdateSetting("brand");
  const [saved, setSaved] = useState(false);
  const form = useForm<BrandSettings>({ resolver: zodResolver(brandSchema), defaultValues: initial });
  const onSubmit = form.handleSubmit((values) =>
    update.mutate(values, {
      onSuccess: () => {
        form.reset(values);
        setSaved(true);
      },
    }),
  );

  return (
    <Form {...form}>
      <SettingsSection
        title={ar.settings.brand.title}
        description={ar.settings.brand.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-brand"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="company"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.settings.brand.company}</FormLabel>
                <FormControl>
                  <Input className="bidi-auto" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="sender_name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.settings.brand.senderName}</FormLabel>
                <FormControl>
                  <Input className="bidi-auto" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="signature"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ar.settings.brand.signature}</FormLabel>
              <FormControl>
                <Textarea rows={3} className="bidi-auto" {...field} />
              </FormControl>
              <FormDescription>{ar.settings.brand.signatureHint}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      </SettingsSection>
    </Form>
  );
}

// --- business hours -------------------------------------------------------------------------------------------
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const hoursSchema = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).min(1, ar.validation.atLeastOneDay),
    start: z.string().regex(TIME, ar.validation.time),
    end: z.string().regex(TIME, ar.validation.time),
    timezone: z.string().min(1, ar.validation.required),
  })
  .refine((v) => v.end > v.start, { path: ["end"], error: ar.validation.endAfterStart });

function DayChips({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={ar.settings.hours.days}>
      {ar.weekdays.map((label, day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            aria-pressed={on}
            data-day={day}
            onClick={() => onChange(on ? value.filter((d) => d !== day) : [...value, day].sort((a, b) => a - b))}
            className={cn(
              "h-9 rounded-sm border px-3 text-sm transition-colors disabled:opacity-60",
              on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-transparent hover:bg-surface-2",
            )}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function BusinessHoursForm({ initial, readOnly }: { initial: BusinessHours; readOnly: boolean }) {
  const update = useUpdateSetting("business_hours");
  const [saved, setSaved] = useState(false);
  const form = useForm<BusinessHours>({ resolver: zodResolver(hoursSchema), defaultValues: initial });
  const onSubmit = form.handleSubmit((values) => {
    const value = { ...values, days: [...values.days].sort((a, b) => a - b) };
    update.mutate(value, {
      onSuccess: () => {
        form.reset(value);
        setSaved(true);
      },
    });
  });

  return (
    <Form {...form}>
      <SettingsSection
        title={ar.settings.hours.title}
        description={ar.settings.hours.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-hours"
      >
        <FormField
          control={form.control}
          name="days"
          render={({ field }) => (
            <FormItem>
              <p className="text-sm leading-none font-medium" aria-hidden>
                {ar.settings.hours.days}
              </p>
              <DayChips value={field.value} onChange={field.onChange} />
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField
            control={form.control}
            name="start"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.settings.hours.start}</FormLabel>
                <FormControl>
                  <Input type="time" step={60} className="tabular" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="end"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.settings.hours.end}</FormLabel>
                <FormControl>
                  <Input type="time" step={60} className="tabular" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="timezone"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{ar.settings.hours.timezone}</FormLabel>
                <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                  <FormControl>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {TIME_ZONES.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        <span dir="ltr">{tz}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      </SettingsSection>
    </Form>
  );
}

// --- LAN access -----------------------------------------------------------------------------------------------
function LanForm({ initial, readOnly }: { initial: boolean; readOnly: boolean }) {
  const update = useUpdateSetting("lan_enabled");
  const [saved, setSaved] = useState(false);
  const form = useForm<{ lan_enabled: boolean }>({ defaultValues: { lan_enabled: initial } });
  const onSubmit = form.handleSubmit((values) =>
    update.mutate(values.lan_enabled, {
      onSuccess: () => {
        form.reset(values);
        setSaved(true);
      },
    }),
  );
  return (
    <Form {...form}>
      <SettingsSection
        title={ar.settings.lan.title}
        description={ar.settings.lan.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
      >
        <SwitchField control={form.control} name="lan_enabled" label={ar.settings.lan.label} />
      </SettingsSection>
    </Form>
  );
}

/** /settings/general: sender identity, business hours, LAN access, install as an app (PWA). */
export default function GeneralSettingsPage() {
  const settings = useSettings();
  const isAdmin = useCurrentUser()?.role === "admin";

  if (settings.isPending) return <SettingsSkeleton />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;

  const s = settings.data;
  return (
    <div className="flex flex-col gap-6">
      {!isAdmin ? <AdminNotice /> : null}
      <BrandForm initial={withDefaults(s.brand, DEFAULT_BRAND)} readOnly={!isAdmin} />
      <BusinessHoursForm initial={withDefaults(s.business_hours, DEFAULT_BUSINESS_HOURS)} readOnly={!isAdmin} />
      <LanForm initial={s.lan_enabled === true} readOnly={!isAdmin} />
      <InstallAppCard />
    </div>
  );
}
