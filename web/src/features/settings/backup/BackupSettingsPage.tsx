import { zodResolver } from "@hookform/resolvers/zod";
import { ArchiveRestore, DatabaseBackup, Download, Plus, ShieldAlert, Sparkles } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { backupDownloadUrl, DEFAULT_BACKUP, useBackups, useCreateBackup } from "@/features/settings/backup/api";
import { tb } from "@/features/settings/backup/i18n";
import { RestoreDialog } from "@/features/settings/backup/RestoreDialog";
import { useSettings, useUpdateSetting } from "@/features/settings/api";
import { NumberField, SwitchField } from "@/features/settings/components/fields";
import { AdminNotice, SettingsSection, SettingsSkeleton } from "@/features/settings/components/SettingsSection";
import { withDefaults } from "@/features/settings/defaults";
import { useIsAdmin } from "@/features/shared-crm/api";
import { crm } from "@/features/shared-crm/i18n";
import type { Backup } from "@/features/shared-crm/types";
import type { BackupSettings } from "@/lib/api/contract";
import { formatDateTime } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

const schema = z.object({
  nightly_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, ar.validation.time),
  keep: z
    .number(ar.validation.number)
    .int(ar.validation.number)
    .min(1, ar.validation.min(1))
    .max(3650, ar.validation.max(3650)),
  mirror_path: z.string().trim().max(500, tb.settings.pathTooLong),
  mirror_include_auth: z.boolean().optional(),
});

function BackupSettingsForm({ initial, readOnly }: { initial: BackupSettings; readOnly: boolean }) {
  const update = useUpdateSetting("backup");
  const [saved, setSaved] = useState(false);
  const form = useForm<BackupSettings>({
    resolver: zodResolver(schema),
    defaultValues: { ...initial, mirror_include_auth: initial.mirror_include_auth === true },
  });
  const includeAuth = form.watch("mirror_include_auth") === true;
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
        title={tb.settings.title}
        description={tb.settings.description}
        onSubmit={onSubmit}
        saving={update.isPending}
        saved={saved}
        dirty={form.formState.isDirty}
        readOnly={readOnly}
        testId="settings-backup"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="nightly_at"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{tb.settings.nightlyAt}</FormLabel>
                <FormControl>
                  <Input type="time" step={60} className="tabular" {...field} />
                </FormControl>
                <FormDescription>{tb.settings.nightlyHint}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <NumberField control={form.control} name="keep" label={tb.settings.keep} description={tb.settings.keepHint} min={1} max={3650} />
        </div>
        <FormField
          control={form.control}
          name="mirror_path"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{tb.settings.mirrorPath}</FormLabel>
              <FormControl>
                <Input dir="ltr" spellCheck={false} className="text-end font-mono" {...field} />
              </FormControl>
              <FormDescription>{tb.settings.mirrorHint}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <SwitchField
          control={form.control}
          name="mirror_include_auth"
          label={tb.settings.includeAuth}
          description={tb.settings.includeAuthHint}
          tone="danger"
        />
        {includeAuth ? (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-sm" data-testid="include-auth-warning">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
            {tb.settings.includeAuthWarning}
          </p>
        ) : null}
      </SettingsSection>
    </Form>
  );
}

function BackupsList() {
  const backups = useBackups();
  const create = useCreateBackup();
  const showSkeleton = useDelayedFlag(backups.isPending);
  const [latest, setLatest] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<Backup | null>(null);

  function createNow() {
    create.mutate(undefined, {
      onSuccess: (b) => {
        setLatest(b.name);
        toast.success(tb.created(b.name));
      },
    });
  }

  const list = backups.data ?? [];
  let body;
  if (backups.isPending) {
    body = showSkeleton ? (
      <div className="flex flex-col gap-2 p-4" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    ) : null;
  } else if (backups.isError) {
    body = <ErrorState className="m-4" error={backups.error} onRetry={() => void backups.refetch()} />;
  } else if (!list.length) {
    body = <EmptyState compact className="m-4" icon={DatabaseBackup} title={tb.empty} description={tb.emptyHint} />;
  } else {
    body = (
      <Table aria-label={tb.tableLabel}>
        <TableHeader className="bg-surface-2">
          <TableRow>
            <TableHead className="px-4 text-meta text-muted-foreground">{tb.cols.name}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tb.cols.size}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tb.cols.date}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tb.cols.reason}</TableHead>
            <TableHead className="px-3">
              <span className="sr-only">{tb.cols.actions}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map((b) => (
            <TableRow key={b.name} data-testid="backup-row" className={cn(b.name === latest && "bg-brand-soft hover:bg-brand-soft")}>
              <TableCell className="px-4">
                <span className="flex items-center gap-2">
                  <Ltr className="font-mono text-meta">{b.name}</Ltr>
                  {b.name === latest ? <StatusChip tone="ok" icon={Sparkles} label={tb.newChip} /> : null}
                </span>
              </TableCell>
              <TableCell className="px-3 tabular">{crm.bytes(b.size)}</TableCell>
              <TableCell className="px-3 tabular">
                <time dateTime={b.created_at}>{formatDateTime(b.created_at)}</time>
              </TableCell>
              <TableCell className="px-3">{b.reason ? (tb.reasons[b.reason] ?? b.reason) : crm.common.none}</TableCell>
              <TableCell className="px-3">
                <span className="flex justify-end gap-1">
                  <Button asChild variant="ghost" size="sm">
                    <a href={backupDownloadUrl(b.name)} download={b.name} aria-label={tb.downloadLabel(b.name)}>
                      <Download aria-hidden />
                      {tb.download}
                    </a>
                  </Button>
                  <Button variant="outline" size="sm" aria-label={tb.restoreLabel(b.name)} onClick={() => setRestoring(b)}>
                    <ArchiveRestore aria-hidden />
                    {tb.restore}
                  </Button>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  return (
    <section aria-labelledby="backups-list" className="flex flex-col overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 pb-3">
        <div className="flex flex-col gap-1">
          <h3 id="backups-list" className="text-title font-semibold">
            {tb.listTitle}
          </h3>
          <p className="text-sm text-muted-foreground">{tb.listHint}</p>
        </div>
        <Button onClick={createNow} disabled={create.isPending}>
          <Plus aria-hidden />
          {create.isPending ? tb.creating : tb.createNow}
        </Button>
      </div>
      <div className="border-t">{body}</div>
      <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} />
    </section>
  );
}

/** /settings/backup: backups list (admin), create now, download, restore gate, and the `backup` setting. */
export default function BackupSettingsPage() {
  const isAdmin = useIsAdmin();
  const settings = useSettings();

  return (
    <section aria-labelledby="backup-title" className="flex flex-col gap-4">
      <title>{`${tb.title} · ${ar.app.name}`}</title>
      <div className="flex flex-col gap-1">
        <h2 id="backup-title" className="text-section font-semibold">
          {tb.title}
        </h2>
        <p className="text-sm text-muted-foreground">{tb.description}</p>
      </div>
      {!isAdmin ? <AdminNotice /> : null}
      {isAdmin ? <BackupsList /> : null}
      {settings.isPending ? (
        <SettingsSkeleton />
      ) : settings.isError ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <BackupSettingsForm initial={withDefaults(settings.data.backup, DEFAULT_BACKUP)} readOnly={!isAdmin} />
      )}
    </section>
  );
}
