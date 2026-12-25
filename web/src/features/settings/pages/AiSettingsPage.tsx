import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/features/auth/api";
import { AiJobsCard, AiQuickTestCard, AiStatusCard } from "@/features/settings/ai/AiExtras";
import { useHealth } from "@/features/health/api";
import { isUnreachable, modelState } from "@/features/health/model";
import { useSettings, useUpdateSetting } from "@/features/settings/api";
import { NumberField, SwitchField } from "@/features/settings/components/fields";
import { AdminNotice, SettingsSection, SettingsSkeleton } from "@/features/settings/components/SettingsSection";
import { DEFAULT_AI, withDefaults } from "@/features/settings/defaults";
import type { AiSettings } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";

const t = ar.settings.ai;

const temperature = z.number(ar.validation.number).min(0, ar.validation.min(0)).max(2, ar.validation.max(2));
const aiSchema = z.object({
  model: z.string().trim().min(1, ar.validation.required).max(100, ar.validation.maxLength(100)),
  temperature_drafts: temperature,
  temperature_structured: temperature,
  think_on_triage: z.boolean(),
  enabled: z.boolean(),
  keep_loaded: z.boolean(),
});

function AiForm({ initial, readOnly }: { initial: AiSettings; readOnly: boolean }) {
  const update = useUpdateSetting("ai");
  const [saved, setSaved] = useState(false);
  const form = useForm<AiSettings>({ resolver: zodResolver(aiSchema), defaultValues: initial });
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
        title={t.title}
        description={t.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-ai"
      >
        <SwitchField control={form.control} name="enabled" label={t.enabled} />
        <SwitchField control={form.control} name="keep_loaded" label={t.keepLoaded} description={t.keepLoadedHint} />
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField
            control={form.control}
            name="model"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t.model}</FormLabel>
                <FormControl>
                  <Input dir="ltr" className="text-end" spellCheck={false} {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <NumberField control={form.control} name="temperature_drafts" label={t.tempDrafts} step={0.1} min={0} max={2} />
          <NumberField
            control={form.control}
            name="temperature_structured"
            label={t.tempStructured}
            step={0.1}
            min={0}
            max={2}
          />
        </div>
        <SwitchField control={form.control} name="think_on_triage" label={t.thinkOnTriage} description={t.thinkHint} />
      </SettingsSection>
    </Form>
  );
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? ar.common.yes : ar.common.no;
  if (typeof v === "number" || typeof v === "string") return String(v);
  return JSON.stringify(v);
}

function ModelHealthCard() {
  const health = useHealth();
  const model = modelState(health.data, health.isError && isUnreachable(health.error));
  const details = model.component
    ? Object.entries(model.component).filter(([, v]) => v === null || typeof v !== "object")
    : [];
  return (
    <section aria-labelledby="ai-health" className="flex flex-col gap-3 rounded-xl border bg-card p-4" data-testid="ai-health">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="ai-health" className="text-title font-semibold">
            {t.health}
          </h2>
          <p className="text-sm text-muted-foreground">{t.healthDescription}</p>
        </div>
        {health.isPending ? <Skeleton className="h-6 w-40" /> : <StatusChip tone={model.tone} label={model.label} />}
      </div>
      {model.hint ? <p className="text-sm text-muted-foreground">{model.hint}</p> : null}
      {!health.isPending && !model.component ? <p className="text-sm text-muted-foreground">{t.noHealth}</p> : null}
      {details.length > 0 ? (
        <dl className="grid gap-x-6 gap-y-1 rounded-lg bg-surface-2 p-3 text-sm sm:grid-cols-2">
          {details.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="font-mono text-meta text-muted-foreground" dir="ltr">
                {k}
              </dt>
              <dd className="truncate tabular" dir="ltr">
                {formatValue(v)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/** /settings/ai: the `ai` setting and the model health from /api/health. */
export default function AiSettingsPage() {
  const settings = useSettings();
  const isAdmin = useCurrentUser()?.role === "admin";
  return (
    <div className="flex flex-col gap-6">
      <ModelHealthCard />
      <AiStatusCard />
      {!isAdmin ? <AdminNotice /> : null}
      {settings.isPending ? (
        <SettingsSkeleton />
      ) : settings.isError ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <AiForm initial={withDefaults(settings.data.ai, DEFAULT_AI)} readOnly={!isAdmin} />
      )}
      <AiJobsCard />
      <AiQuickTestCard />
    </div>
  );
}
