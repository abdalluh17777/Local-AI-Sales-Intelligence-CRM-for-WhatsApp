import { zodResolver } from "@hookform/resolvers/zod";
import { CircleCheck, Loader2, MailCheck, MailWarning } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/features/auth/api";
import { NumberField, SwitchField } from "@/features/settings/components/fields";
import { AdminNotice, SettingsSection, SettingsSkeleton } from "@/features/settings/components/SettingsSection";
import { UnavailableCard } from "@/features/shared-wa/components/form";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

import { useEmailSettings, useSaveEmailSettings, useTestEmail, type EmailSettings, type EmailSettingsIn } from "./api";
import { te } from "./i18n";

const s = te.settings;

const schema = z.object({
  host: z.string().trim().min(1, s.hostRequired).max(200),
  port: z.number(s.portInvalid).int(s.portInvalid).min(1, s.portInvalid).max(65535, s.portInvalid),
  username: z.string().trim().max(320),
  password: z.string().max(500),
  from_name: z.string().trim().max(200),
  from_email: z.string().trim().min(1, s.fromRequired).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, ar.validation.email),
  use_tls: z.boolean(),
});

function SettingsForm({ initial, readOnly }: { initial: EmailSettings; readOnly: boolean }) {
  const save = useSaveEmailSettings();
  const [saved, setSaved] = useState(false);
  const form = useForm<EmailSettingsIn>({
    resolver: zodResolver(schema),
    defaultValues: {
      host: initial.host,
      port: initial.port,
      username: initial.username,
      password: "",
      from_name: initial.fromName,
      from_email: initial.fromEmail,
      use_tls: initial.useTls,
    },
  });
  const onSubmit = form.handleSubmit((values) =>
    save.mutate(values, {
      onSuccess: () => {
        form.reset({ ...values, password: "" });
        setSaved(true);
        toast.success(s.saved);
      },
      onError: (err) => toast.error(errorMessage(err)),
    }),
  );
  const text = (name: "host" | "username" | "from_name" | "from_email", label: string, ltr = true, type = "text") => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input type={type} dir={ltr ? "ltr" : "auto"} spellCheck={false} autoComplete="off" {...field} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
  return (
    <Form {...form}>
      <SettingsSection
        title={s.title}
        description={s.description}
        onSubmit={onSubmit}
        saving={save.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-email"
      >
        <p
          className={initial.configured ? "flex items-center gap-2 text-sm text-ok" : "flex items-center gap-2 text-sm text-warn"}
          data-testid="email-configured"
        >
          {initial.configured ? <CircleCheck className="size-4" aria-hidden /> : <MailWarning className="size-4" aria-hidden />}
          {initial.configured ? s.configured : s.notConfigured}
        </p>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
          {text("host", s.host)}
          <NumberField control={form.control} name="port" label={s.port} min={1} max={65535} />
        </div>
        <SwitchField control={form.control} name="use_tls" label={s.tls} description={s.tlsHint} />
        <div className="grid gap-4 sm:grid-cols-2">
          {text("username", s.username)}
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{s.password}</FormLabel>
                <FormControl>
                  <Input
                    type="password"
                    dir="ltr"
                    autoComplete="new-password"
                    placeholder={initial.hasPassword ? "••••••••" : s.passwordNew}
                    data-testid="email-password"
                    {...field}
                  />
                </FormControl>
                {initial.hasPassword ? <FormDescription>{s.passwordSet}</FormDescription> : null}
                <FormMessage />
              </FormItem>
            )}
          />
          {text("from_name", s.fromName, false)}
          {text("from_email", s.fromAddress, true, "email")}
        </div>
      </SettingsSection>
    </Form>
  );
}

function TestCard({ to, configured, disabled }: { to: string; configured: boolean; disabled: boolean }) {
  const test = useTestEmail();
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-labelledby="email-test-title" data-testid="email-test">
      <div>
        <h2 id="email-test-title" className="text-title font-semibold">
          {s.testTitle}
        </h2>
        <p className="text-sm text-muted-foreground">
          {s.testHint} <Ltr>{to}</Ltr>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !configured || test.isPending}
          title={configured ? undefined : s.testNeedsSave}
          onClick={() => test.mutate(undefined, { onSuccess: (r) => toast.success(s.testOk(r.to || to)) })}
          data-testid="email-test-send"
        >
          {test.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <MailCheck aria-hidden />}
          {test.isPending ? s.testing : s.test}
        </Button>
        {!configured ? <span className="text-meta text-muted-foreground">{s.testNeedsSave}</span> : null}
      </div>
      {test.isError ? (
        <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad" data-testid="email-test-error">
          {errorMessage(test.error)}
        </p>
      ) : null}
    </section>
  );
}

/** الإعدادات › البريد: SMTP server and sender (the password never comes back: «محفوظة»), and a test message. */
export default function EmailSettingsPage() {
  const me = useCurrentUser();
  const isAdmin = me?.role === "admin";
  const settings = useEmailSettings(isAdmin);
  if (!isAdmin) return <AdminNotice />;
  if (settings.isPending) return <SettingsSkeleton />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  if (settings.data === null) return <UnavailableCard title={s.unavailable} hint={te.notConfiguredBody} />;
  return (
    <div className="flex flex-col gap-6">
      <SettingsForm key={String(settings.data.configured)} initial={settings.data} readOnly={!isAdmin} />
      <TestCard to={me?.email ?? ""} configured={settings.data.configured} disabled={!isAdmin} />
    </div>
  );
}
