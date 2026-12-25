import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash } from "lucide-react";
import { useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { z } from "zod";

import { ErrorState } from "@/components/ErrorState";
import { TagInput } from "@/components/TagInput";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { useCurrentUser } from "@/features/auth/api";
import { useSettings, useUpdateSetting } from "@/features/settings/api";
import { NumberField, SwitchField } from "@/features/settings/components/fields";
import { AdminNotice, SettingsSection, SettingsSkeleton } from "@/features/settings/components/SettingsSection";
import { DEFAULT_OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT_PHRASES, DEFAULT_SENDING_POLICY, withDefaults } from "@/features/settings/defaults";
import type { SendingPolicy } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";

const t = ar.settings.sending;

// Ranges match the API's validation (api/app/schemas/settings.py, SendingPolicy).

const int = (min: number, max: number) =>
  z
    .number(ar.validation.number)
    .int(ar.validation.number)
    .min(min, ar.validation.min(min))
    .max(max, ar.validation.max(max));

const policySchema = z
  .object({
    warmup: z.array(z.object({ days: int(1, 365), cap: int(1, 10000) })).max(10),
    steady_cap: int(1, 10000),
    min_gap_seconds: int(0, 86400),
    jitter_pct: int(0, 100),
    typing_min_s: int(0, 60),
    typing_max_s: int(0, 120),
    no_links_first: z.boolean(),
    dedupe_days: int(0, 3650),
    followup_after_read_days: int(0, 365),
    followup_after_send_days: int(0, 365),
    consecutive_failures_pause: int(1, 100),
    kill_switch: z.boolean(),
  })
  .refine((v) => v.typing_max_s >= v.typing_min_s, { path: ["typing_max_s"], error: ar.validation.rangeOrder });

function SubHeading({ children }: { children: string }) {
  return <h3 className="text-sm font-semibold text-muted-foreground">{children}</h3>;
}

function PolicyForm({ initial, readOnly }: { initial: SendingPolicy; readOnly: boolean }) {
  const update = useUpdateSetting("sending_policy");
  const [saved, setSaved] = useState(false);
  const form = useForm<SendingPolicy>({ resolver: zodResolver(policySchema), defaultValues: initial });
  const warmup = useFieldArray({ control: form.control, name: "warmup" });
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
        testId="settings-sending"
      >
        <section className="flex flex-col gap-3">
          <SubHeading>{t.warmup}</SubHeading>
          <p className="text-sm text-muted-foreground">{t.warmupHint}</p>
          <ol className="flex flex-col gap-3">
            {warmup.fields.map((f, i) => (
              <li key={f.id} className="flex flex-wrap items-end gap-3 rounded-lg border p-3" aria-label={t.warmupStage(i + 1)}>
                <span className="w-full text-meta font-semibold text-muted-foreground sm:w-auto sm:pb-2.5">
                  {t.warmupStage(i + 1)}
                </span>
                <NumberField control={form.control} name={`warmup.${i}.days`} label={t.warmupDays} min={1} className="w-32" />
                <NumberField control={form.control} name={`warmup.${i}.cap`} label={t.warmupCap} min={1} className="w-32" />
                {!readOnly ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => warmup.remove(i)}
                    aria-label={t.warmupRemove(i + 1)}
                  >
                    <Trash aria-hidden />
                  </Button>
                ) : null}
              </li>
            ))}
          </ol>
          {!readOnly ? (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => warmup.append({ days: 7, cap: 50 })}>
                <Plus aria-hidden />
                {t.warmupAdd}
              </Button>
            </div>
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <SubHeading>{t.limits}</SubHeading>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <NumberField control={form.control} name="steady_cap" label={t.steadyCap} min={1} />
            <NumberField control={form.control} name="min_gap_seconds" label={t.minGap} min={0} />
            <NumberField control={form.control} name="jitter_pct" label={t.jitter} min={0} max={100} />
            <NumberField control={form.control} name="typing_min_s" label={t.typingMin} min={0} />
            <NumberField control={form.control} name="typing_max_s" label={t.typingMax} min={0} />
            <NumberField control={form.control} name="dedupe_days" label={t.dedupeDays} min={0} />
          </div>
          <SwitchField control={form.control} name="no_links_first" label={t.noLinksFirst} />
        </section>

        <section className="flex flex-col gap-3">
          <SubHeading>{t.followups}</SubHeading>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField control={form.control} name="followup_after_read_days" label={t.followupRead} min={0} />
            <NumberField control={form.control} name="followup_after_send_days" label={t.followupSend} min={0} />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <SubHeading>{t.safety}</SubHeading>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField control={form.control} name="consecutive_failures_pause" label={t.failuresPause} min={1} />
          </div>
          <SwitchField
            control={form.control}
            name="kill_switch"
            label={t.killSwitch}
            description={t.killSwitchHint}
            tone="danger"
          />
        </section>
      </SettingsSection>
    </Form>
  );
}

const keywordsSchema = z.object({
  keywords: z.array(z.string().trim().min(1)).min(1, ar.validation.atLeastOneWord).max(200),
});

function OptOutForm({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  const update = useUpdateSetting("opt_out_keywords");
  const [saved, setSaved] = useState(false);
  const form = useForm<{ keywords: string[] }>({ resolver: zodResolver(keywordsSchema), defaultValues: { keywords: initial } });
  const onSubmit = form.handleSubmit((values) =>
    update.mutate(values.keywords, {
      onSuccess: () => {
        form.reset(values);
        setSaved(true);
      },
    }),
  );
  return (
    <Form {...form}>
      <SettingsSection
        title={ar.settings.optOut.title}
        description={ar.settings.optOut.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-optout"
      >
        <FormField
          control={form.control}
          name="keywords"
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <TagInput
                  value={field.value}
                  onChange={field.onChange}
                  label={ar.settings.optOut.label}
                  placeholder={ar.settings.optOut.placeholder}
                  removeLabel={ar.settings.optOut.remove}
                  disabled={readOnly}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </SettingsSection>
    </Form>
  );
}

const phrasesSchema = z.object({
  phrases: z.array(z.string().trim().min(1)).max(200),
});

/** How the two lists are used: automatic opt-out vs a suspected one the operator decides. */
function OptOutRules() {
  const o = ar.settings.optOut;
  return (
    <dl className="grid gap-2 sm:grid-cols-2" data-testid="optout-rules">
      <div className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2">
        <dt className="text-sm font-semibold text-bad">{o.automatic}</dt>
        <dd className="text-meta text-foreground">{o.automaticHint}</dd>
      </div>
      <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2">
        <dt className="text-sm font-semibold text-warn">{o.suspected}</dt>
        <dd className="text-meta text-foreground">{o.suspectedHint}</dd>
      </div>
    </dl>
  );
}

function OptOutPhrasesForm({ initial, readOnly }: { initial: string[]; readOnly: boolean }) {
  const update = useUpdateSetting("opt_out_phrases");
  const [saved, setSaved] = useState(false);
  const form = useForm<{ phrases: string[] }>({ resolver: zodResolver(phrasesSchema), defaultValues: { phrases: initial } });
  const onSubmit = form.handleSubmit((values) =>
    update.mutate(values.phrases, {
      onSuccess: () => {
        form.reset(values);
        setSaved(true);
      },
    }),
  );
  return (
    <Form {...form}>
      <SettingsSection
        title={ar.settings.optOut.phrasesTitle}
        description={ar.settings.optOut.phrasesDescription}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-optout-phrases"
      >
        <FormField
          control={form.control}
          name="phrases"
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <TagInput
                  value={field.value}
                  onChange={field.onChange}
                  label={ar.settings.optOut.phrasesLabel}
                  placeholder={ar.settings.optOut.phrasesPlaceholder}
                  removeLabel={ar.settings.optOut.remove}
                  disabled={readOnly}
                  splitOnComma={false}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </SettingsSection>
    </Form>
  );
}

/** /settings/sending: every field of `sending_policy` plus the opt-out keywords and explicit phrases. */
export default function SendingSettingsPage() {
  const settings = useSettings();
  const isAdmin = useCurrentUser()?.role === "admin";

  if (settings.isPending) return <SettingsSkeleton />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;

  const s = settings.data;
  const keywords = Array.isArray(s.opt_out_keywords) ? s.opt_out_keywords : DEFAULT_OPT_OUT_KEYWORDS;
  const phrases = Array.isArray(s.opt_out_phrases) ? s.opt_out_phrases : DEFAULT_OPT_OUT_PHRASES;
  return (
    <div className="flex flex-col gap-6">
      {!isAdmin ? <AdminNotice /> : null}
      <PolicyForm initial={withDefaults(s.sending_policy, DEFAULT_SENDING_POLICY)} readOnly={!isAdmin} />
      <OptOutRules />
      <div className="grid gap-6 xl:grid-cols-2">
        <OptOutForm initial={keywords} readOnly={!isAdmin} />
        <OptOutPhrasesForm initial={phrases} readOnly={!isAdmin} />
      </div>
    </div>
  );
}
