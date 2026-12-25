import { KeyRound, Loader2, Pencil, Plus, Send, ShieldAlert, Trash2, Webhook } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCurrentUser } from "@/features/auth/api";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { Field, RelativeTime, SimpleSelect, UnavailableCard } from "@/features/shared-wa/components/form";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

import {
  looksLocal,
  looksMetadata,
  useApiTokens,
  useCreateToken,
  useDeleteWebhook,
  useRevokeToken,
  useSaveWebhook,
  useTestWebhook,
  useWebhookEvents,
  useWebhooks,
  type ApiTokenRow,
  type WebhookEvent,
  type WebhookRow,
} from "./api";
import { tg } from "./i18n";

function Card({ title, description, icon, actions, children, testId }: { title: string; description: ReactNode; icon: ReactNode; actions?: ReactNode; children: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col rounded-xl border bg-card" data-testid={testId}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 text-muted-foreground">{icon}</span>
          <div className="min-w-0">
            <h2 id={id} className="text-title font-semibold">
              {title}
            </h2>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className="min-w-0 p-4">{children}</div>
    </section>
  );
}

// --- tokens ----------------------------------------------------------------------------------------------------

//: «استقبال طلبات الموقع» is the default; «كتابة» needs an explicit confirmation.
const SCOPE_SETS: Record<string, ("intake" | "read" | "write")[]> = { intake: ["intake"], read: ["read"], write: ["write"] };

function scopeLabel(scopes: string[]): string {
  if (scopes.includes("write")) return tg.tokens.scopes.write ?? "write";
  const parts = scopes.map((s) => tg.tokens.scopes[s] ?? s);
  return parts.join(" + ") || "—";
}

function tokenStatus(t: ApiTokenRow) {
  if (!t.active) return <StatusChip tone="neutral" label={tg.tokens.revoked} />;
  if (t.expired) return <StatusChip tone="warn" label={tg.tokens.expired} />;
  return <StatusChip tone="ok" label={tg.tokens.active} />;
}

/** A secret or token shown once after it is created, with a copy button. */
function ShownOnce({
  value,
  title,
  body,
  label,
  copyLabel,
  copiedLabel,
  onClose,
  testId,
}: {
  value: string | null;
  title: string;
  body: string;
  label?: string;
  copyLabel: string;
  copiedLabel: string;
  onClose: () => void;
  testId: string;
}) {
  return (
    <Dialog open={value !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg" data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        {value ? (
          <div className="flex flex-col gap-2">
            {label ? (
              <p className="text-sm font-medium" dir="auto">
                {label}
              </p>
            ) : null}
            <code dir="ltr" className="block rounded-lg border bg-surface-2 p-3 font-mono text-sm break-all select-all" data-testid={`${testId}-value`}>
              {value}
            </code>
            <div>
              <CopyButton value={value} label={copyLabel} copiedLabel={copiedLabel} testId={`${testId}-copy`} />
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose} data-testid={`${testId}-done`}>
            {tg.tokens.done}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateTokenDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (token: string, name: string) => void }) {
  const create = useCreateToken();
  const [name, setName] = useState("");
  const [scope, setScope] = useState("intake");
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [expires, setExpires] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const isWrite = scope === "write";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!name.trim() || (isWrite && !confirmWrite)) return;
    create.mutate(
      {
        name: name.trim(),
        scopes: SCOPE_SETS[scope] ?? ["intake"],
        expires_at: expires ? new Date(Date.now() + Number(expires) * 86_400_000).toISOString() : null,
        ...(isWrite ? { confirm_write: true } : {}),
      },
      {
        onSuccess: ({ token }) => {
          onOpenChange(false);
          setName("");
          setScope("intake");
          setConfirmWrite(false);
          setSubmitted(false);
          onCreated(token, name.trim());
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !create.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md" data-testid="token-create">
        <DialogHeader>
          <DialogTitle>{tg.tokens.create}</DialogTitle>
          <DialogDescription>{tg.tokens.description}</DialogDescription>
        </DialogHeader>
        <form id="token-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
          <Field label={tg.tokens.name} error={submitted && !name.trim() ? tg.tokens.nameRequired : null} required>
            {(id) => <Input id={id} dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder={tg.tokens.namePlaceholder} maxLength={100} data-testid="token-name" />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tg.tokens.scope} hint={tg.tokens.scopeHint}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={scope}
                  onChange={(v) => {
                    setScope(v ?? "intake");
                    setConfirmWrite(false);
                  }}
                  options={Object.keys(SCOPE_SETS).map((k) => ({ value: k, label: tg.tokens.scopes[k] ?? k }))}
                  testId="token-scope"
                />
              )}
            </Field>
            <Field label={tg.tokens.expires}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={expires}
                  onChange={setExpires}
                  noneLabel={tg.tokens.expiresNever}
                  options={[30, 90, 365].map((n) => ({ value: String(n), label: tg.tokens.expiresDays(n) }))}
                />
              )}
            </Field>
          </div>
          {isWrite ? (
            <div role="alert" className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm" data-testid="token-write-warning">
              <p className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                {tg.tokens.writeWarning}
              </p>
              <label className="flex items-start gap-2">
                <Checkbox checked={confirmWrite} onCheckedChange={(v) => setConfirmWrite(v === true)} className="mt-0.5" data-testid="token-confirm-write" />
                {tg.tokens.writeConfirm}
              </label>
              {submitted && !confirmWrite ? (
                <p className="text-meta text-bad" data-testid="token-confirm-required">
                  {tg.tokens.writeConfirmRequired}
                </p>
              ) : null}
            </div>
          ) : null}
          {create.isError ? (
            <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {errorMessage(create.error)}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={create.isPending}>
            {ar.common.cancel}
          </Button>
          <Button type="submit" form="token-form" disabled={create.isPending} data-testid="token-create-submit">
            {create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <KeyRound aria-hidden />}
            {tg.tokens.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


function TokensCard({ isAdmin }: { isAdmin: boolean }) {
  const tokens = useApiTokens();
  const revoke = useRevokeToken();
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<{ token: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenRow | null>(null);
  const rows = tokens.data ?? [];
  let body: ReactNode;
  if (tokens.isPending) body = <Skeleton className="h-24 w-full" />;
  else if (tokens.isError) body = <ErrorState error={tokens.error} onRetry={() => void tokens.refetch()} />;
  else if (tokens.data === null) body = <UnavailableCard title={tg.unavailable} hint={tg.tokens.description} />;
  else if (!rows.length) body = <EmptyState compact icon={KeyRound} title={tg.tokens.empty} className="border-0" />;
  else
    body = (
      <div className="overflow-x-auto">
        <Table aria-label={tg.tokens.title} data-testid="tokens-table">
          <TableHeader>
            <TableRow>
              <TableHead>{tg.tokens.name}</TableHead>
              <TableHead>{tg.tokens.prefix}</TableHead>
              <TableHead>{tg.tokens.scope}</TableHead>
              <TableHead>{tg.tokens.created}</TableHead>
              <TableHead>{tg.tokens.lastUsed}</TableHead>
              <TableHead>{tg.tokens.status}</TableHead>
              <TableHead>
                <span className="sr-only">{tg.tokens.revoke}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={t.id} data-testid="token-row" data-active={t.active || undefined}>
                <TableCell className="font-medium" dir="auto">
                  {t.name}
                </TableCell>
                <TableCell>{t.prefix ? <Ltr className="font-mono text-meta">{`${t.prefix}…`}</Ltr> : "—"}</TableCell>
                <TableCell className="text-meta" data-testid="token-scope-cell">
                  {t.scopes.includes("write") ? <StatusChip tone="warn" label={scopeLabel(t.scopes)} /> : scopeLabel(t.scopes)}
                </TableCell>
                <TableCell>
                  <RelativeTime value={t.createdAt} />
                  {t.createdByName ? <span className="block text-meta text-muted-foreground">{tg.tokens.createdBy(t.createdByName)}</span> : null}
                </TableCell>
                <TableCell>{t.lastUsedAt ? <RelativeTime value={t.lastUsedAt} /> : <span className="text-faint">{tg.tokens.never}</span>}</TableCell>
                <TableCell>{tokenStatus(t)}</TableCell>
                <TableCell className="text-end">
                  {isAdmin && t.active ? (
                    <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setRevoking(t)} aria-label={`${tg.tokens.revoke}: ${t.name}`}>
                      <Trash2 aria-hidden />
                      {tg.tokens.revoke}
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  return (
    <Card
      title={tg.tokens.title}
      description={tg.tokens.description}
      icon={<KeyRound className="size-5" aria-hidden />}
      testId="tokens-card"
      actions={
        isAdmin && tokens.data !== null ? (
          <Button size="sm" onClick={() => setCreating(true)} data-testid="token-new">
            <Plus aria-hidden />
            {tg.tokens.create}
          </Button>
        ) : null
      }
    >
      {body}
      <CreateTokenDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(token, name) => {
          toast.success(tg.tokens.createdToast);
          setShown({ token, name });
        }}
      />
      <ShownOnce
        value={shown?.token ?? null}
        label={shown?.name}
        title={tg.tokens.shownOnceTitle}
        body={tg.tokens.shownOnceBody}
        copyLabel={tg.tokens.copy}
        copiedLabel={tg.tokens.copied}
        onClose={() => setShown(null)}
        testId="token-shown"
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={revoking ? tg.tokens.revokeTitle(revoking.name) : tg.tokens.revoke}
        description={tg.tokens.revokeBody}
        confirmLabel={tg.tokens.revoke}
        variant="danger"
        onConfirm={async () => {
          if (!revoking) return;
          await revoke.mutateAsync(revoking.id);
          toast.success(tg.tokens.revoked2);
        }}
      />
    </Card>
  );
}

// --- webhooks --------------------------------------------------------------------------------------------------

function eventLabel(event: string, events: WebhookEvent[] | undefined): string {
  return events?.find((e) => e.event === event)?.label ?? tg.hooks.eventLabels[event] ?? event;
}

function WebhookDialog({
  open,
  onOpenChange,
  editing,
  onSecret,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing: WebhookRow | null;
  onSecret: (secret: string) => void;
}) {
  const save = useSaveWebhook();
  const events = useWebhookEvents();
  const [url, setUrl] = useState(editing?.url ?? "");
  const [rotate, setRotate] = useState(false);
  const [picked, setPicked] = useState<string[]>(editing?.events ?? ["inbox.reply"]);
  const [active, setActive] = useState(editing?.active ?? true);
  const [allowPrivate, setAllowPrivate] = useState(editing?.allowPrivate ?? false);
  const [submitted, setSubmitted] = useState(false);
  const known = events.data ?? [];
  const all = [...new Set([...known.map((e) => e.event), ...picked])];
  const urlOk = /^https?:\/\/\S{4,}$/i.test(url.trim());
  const local = urlOk && looksLocal(url);
  const metadata = urlOk && looksMetadata(url);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!urlOk || !picked.length) return;
    const privacy = allowPrivate !== (editing?.allowPrivate ?? false) ? { allow_private: allowPrivate } : {};
    save.mutate(
      { id: editing?.id, body: { url: url.trim(), events: picked, is_active: active, ...(editing && rotate ? { rotate_secret: true } : {}), ...privacy } },
      {
        onSuccess: ({ secret }) => {
          toast.success(tg.hooks.saved);
          onOpenChange(false);
          if (secret) onSecret(secret);
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg" data-testid="webhook-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? tg.hooks.editTitle : tg.hooks.newTitle}</DialogTitle>
          <DialogDescription>{tg.hooks.description}</DialogDescription>
        </DialogHeader>
        <form id="webhook-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
          <Field label={tg.hooks.url} error={submitted && !urlOk ? tg.hooks.urlInvalid : null} required>
            {(id) => <Input id={id} dir="ltr" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/crm" data-testid="webhook-url" />}
          </Field>
          {local ? (
            <div role="note" className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-meta" data-testid="webhook-local-warning">
              <p className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                {metadata ? tg.hooks.metadataWarning : tg.hooks.localWarning}
              </p>
              {metadata ? (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={allowPrivate} onCheckedChange={(v) => setAllowPrivate(v === true)} className="mt-0.5" data-testid="webhook-allow-private" />
                  {tg.hooks.allowPrivate}
                </label>
              ) : null}
            </div>
          ) : null}
          {editing ? (
            <div className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
              <span className="font-medium">{tg.hooks.secret}</span>
              {editing.secretHint ? (
                <span className="text-meta text-muted-foreground">
                  {tg.hooks.secretHint("")}
                  <Ltr className="font-mono">{editing.secretHint}</Ltr>
                </span>
              ) : null}
              <label className="flex items-center gap-2">
                <Checkbox checked={rotate} onCheckedChange={(v) => setRotate(v === true)} data-testid="webhook-rotate" />
                {tg.hooks.rotate}
              </label>
            </div>
          ) : (
            <p className="rounded-lg bg-surface-2 px-3 py-2 text-meta text-muted-foreground">{tg.hooks.secretNew}</p>
          )}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{tg.hooks.events}</legend>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {all.map((ev) => (
                <li key={ev}>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={picked.includes(ev)}
                      onCheckedChange={(v) => setPicked((p) => (v === true ? [...p, ev] : p.filter((x) => x !== ev)))}
                      className="mt-0.5"
                      data-testid={`webhook-event-${ev}`}
                    />
                    <span className="flex flex-col">
                      <span>{eventLabel(ev, known)}</span>
                      <Ltr className="font-mono text-meta text-muted-foreground">{ev}</Ltr>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {submitted && !picked.length ? (
              <p role="alert" className="text-meta text-bad">
                {tg.hooks.eventsRequired}
              </p>
            ) : null}
          </fieldset>
          <label className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
            {tg.hooks.active}
            <Switch checked={active} onCheckedChange={setActive} aria-label={tg.hooks.active} />
          </label>
          {save.isError ? (
            <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {errorMessage(save.error)}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            {ar.common.cancel}
          </Button>
          <Button type="submit" form="webhook-form" disabled={save.isPending} data-testid="webhook-save">
            {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {ar.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function lastStatusChip(w: WebhookRow) {
  if (!w.lastStatus) return <span className="text-meta text-faint">{tg.hooks.noDeliveries}</span>;
  const code = Number(w.lastStatus);
  const ok = (Number.isFinite(code) && code >= 200 && code < 300) || /^(ok|delivered|success)/i.test(w.lastStatus);
  // The API stores the HTTP code or the transport error ("ConnectError: …"): an Arabic verdict, the raw text after it.
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <StatusChip tone={ok ? "ok" : "bad"} label={ok ? tg.hooks.statusOk : tg.hooks.statusFailed} />
      <bdi dir="ltr" className="max-w-64 truncate font-mono text-meta" data-testid="webhook-last-status" title={w.lastStatus}>
        {w.lastStatus}
      </bdi>
    </span>
  );
}

function WebhooksCard({ isAdmin }: { isAdmin: boolean }) {
  const hooks = useWebhooks();
  const events = useWebhookEvents();
  const del = useDeleteWebhook();
  const test = useTestWebhook();
  const [editing, setEditing] = useState<WebhookRow | "new" | null>(null);
  const [deleting, setDeleting] = useState<WebhookRow | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const rows = hooks.data ?? [];
  const runTest = (w: WebhookRow) =>
    test.mutate(w.id, {
      onSuccess: (r) => (r.ok ? toast.success(tg.hooks.testOk(r.status)) : toast.error(tg.hooks.testFailed(r.error ?? r.status))),
      onError: (err) => toast.error(tg.hooks.testFailed(errorMessage(err))),
    });
  let body: ReactNode;
  if (hooks.isPending) body = <Skeleton className="h-24 w-full" />;
  else if (hooks.isError) body = <ErrorState error={hooks.error} onRetry={() => void hooks.refetch()} />;
  else if (hooks.data === null) body = <UnavailableCard title={tg.unavailable} hint={tg.hooks.description} />;
  else if (!rows.length) body = <EmptyState compact icon={Webhook} title={tg.hooks.empty} className="border-0" />;
  else
    body = (
      <ul className="flex flex-col gap-2" data-testid="webhooks-list">
        {rows.map((w) => (
          <li key={w.id} className="flex flex-col gap-2 rounded-lg border p-3" data-testid="webhook-row">
            <div className="flex flex-wrap items-center gap-2">
              <Ltr className={cn("min-w-0 flex-1 truncate font-mono text-sm", !w.active && "text-muted-foreground")}>{w.url}</Ltr>
              {w.isLocal ? (
                <span title={tg.hooks.localHint} data-testid="webhook-local">
                  <StatusChip tone="warn" icon={ShieldAlert} label={tg.hooks.localChip} />
                </span>
              ) : null}
              <StatusChip tone={w.active ? "ok" : "neutral"} label={w.active ? tg.hooks.active : tg.hooks.inactive} />
            </div>
            <div className="flex flex-wrap gap-1">
              {w.events.map((ev) => (
                <span key={ev} className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta" title={ev}>
                  {eventLabel(ev, events.data)}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                {tg.hooks.lastStatus}: {lastStatusChip(w)}
              </span>
              {w.lastDeliveredAt ? <RelativeTime value={w.lastDeliveredAt} /> : null}
              {w.failures ? <span className="text-bad tabular">{tg.hooks.failures(w.failures)}</span> : null}
              {w.pending ? <span className="tabular">{tg.hooks.pendingCount(w.pending)}</span> : null}
              {w.failed ? <span className="text-bad tabular">{tg.hooks.failedCount(w.failed)}</span> : null}
              {isAdmin ? (
                <span className="ms-auto flex flex-wrap gap-1">
                  <Button size="sm" variant="outline" onClick={() => runTest(w)} disabled={test.isPending} data-testid="webhook-test">
                    {test.isPending && test.variables === w.id ? <Loader2 className="animate-spin" aria-hidden /> : <Send className="rtl:rotate-180" aria-hidden />}
                    {tg.hooks.test}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(w)} aria-label={`${tg.hooks.edit}: ${w.url}`} data-testid="webhook-edit">
                    <Pencil aria-hidden />
                    {tg.hooks.edit}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => setDeleting(w)} aria-label={`${tg.hooks.delete}: ${w.url}`} data-testid="webhook-delete">
                    <Trash2 aria-hidden />
                    {tg.hooks.delete}
                  </Button>
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    );
  return (
    <Card
      title={tg.hooks.title}
      description={tg.hooks.description}
      icon={<Webhook className="size-5" aria-hidden />}
      testId="webhooks-card"
      actions={
        isAdmin && hooks.data !== null ? (
          <Button size="sm" onClick={() => setEditing("new")} data-testid="webhook-new">
            <Plus aria-hidden />
            {tg.hooks.add}
          </Button>
        ) : null
      }
    >
      {body}
      {editing ? (
        <WebhookDialog
          key={editing === "new" ? "new" : editing.id}
          open
          onOpenChange={(o) => !o && setEditing(null)}
          editing={editing === "new" ? null : editing}
          onSecret={setSecret}
        />
      ) : null}
      <ShownOnce
        value={secret}
        title={tg.hooks.secretShownTitle}
        body={tg.hooks.secretShownBody}
        copyLabel={tg.hooks.copySecret}
        copiedLabel={tg.hooks.copiedSecret}
        onClose={() => setSecret(null)}
        testId="webhook-secret-shown"
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={tg.hooks.deleteTitle}
        description={tg.hooks.deleteBody}
        confirmLabel={tg.hooks.delete}
        variant="danger"
        onConfirm={async () => {
          if (!deleting) return;
          await del.mutateAsync(deleting.id);
          toast.success(tg.hooks.deleted);
        }}
      />
    </Card>
  );
}

// --- intake documentation --------------------------------------------------------------------------------------

function Snippet({ label, code, testId }: { label: string; code: string; testId?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{label}</h3>
        <CopyButton value={code} label={tg.intake.copy} copiedLabel={tg.intake.copied} size="xs" variant="ghost" />
      </div>
      <pre dir="ltr" className="overflow-x-auto rounded-lg border bg-surface-2 p-3 text-start font-mono text-meta leading-relaxed" data-testid={testId}>
        {code}
      </pre>
    </div>
  );
}

function IntakeCard() {
  const origin = typeof window === "undefined" ? "http://127.0.0.1:8820" : window.location.origin;
  const endpoint = `${origin}/api/intake/lead`;
  const sample = JSON.stringify(
    {
      company_name: "شركة المثال العقارية",
      contact_name: "محمد العتيبي",
      phone: "0500000000",
      email: "m@example.com",
      city: "الرياض",
      note: "نرغب في عرض توضيحي",
      source: "الموقع",
    },
    null,
    2,
  );
  const curl = [`curl -X POST "${endpoint}" \\`, `  -H "Authorization: Bearer <token>" \\`, `  -H "Content-Type: application/json; charset=utf-8" \\`, `  --data-binary @lead.json`].join("\n");
  return (
    <Card title={tg.intake.title} description={tg.intake.description} icon={<Send className="size-5 rtl:rotate-180" aria-hidden />} testId="intake-card">
      <div className="flex flex-col gap-4">
        <Snippet label={tg.intake.endpoint} code={`POST ${endpoint}`} testId="intake-endpoint" />
        <Snippet label={tg.intake.headers} code={"Authorization: Bearer <token>\nContent-Type: application/json"} />
        <Snippet label={tg.intake.body} code={sample} />
        <p className="text-meta text-muted-foreground">{tg.intake.fields}</p>
        <p className="text-meta text-muted-foreground">{tg.intake.curlHint}</p>
        <Snippet label={tg.intake.curl} code={curl} testId="intake-curl" />
        <p className="flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2 text-meta text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {tg.intake.lanNote}
        </p>
      </div>
    </Card>
  );
}

/** الإعدادات › الواجهة البرمجية: API tokens, outbound webhooks and the website intake documentation. */
export default function ApiSettingsPage() {
  const isAdmin = useCurrentUser()?.role === "admin";
  return (
    <div className="flex flex-col gap-6">
      {!isAdmin ? <AdminNotice /> : null}
      <TokensCard isAdmin={isAdmin} />
      <WebhooksCard isAdmin={isAdmin} />
      <IntakeCard />
    </div>
  );
}
