// Tabs of the company page (besides the overview): contacts, conversations, deals, tasks, memory, change history.

import { BookOpen, Handshake, History, ListTodo, MessageCircle, Pencil, Plus, Star, UserRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAddCompanyMemory, useCompanyMemory, useUpdateMemoryDoc } from "@/features/companies/api";
import { companiesText } from "@/features/companies/i18n";
import { ContactDrawer } from "@/features/contacts/components/ContactDrawer";
import { DealFormDrawer } from "@/features/deals/components/DealFormDrawer";
import { useDeals } from "@/features/deals/api";
import { useAudit, useCompanyConversations } from "@/features/shared-crm/api";
import { channelDisplay, isPhoneKind, sortChannels } from "@/features/shared-crm/channels";
import { Field, MoneySar, Panel, RelativeTime } from "@/features/shared-crm/components/bits";
import { ChannelKindChip, WaBadge } from "@/features/shared-crm/components/ChannelEditor";
import { ConversationStateChip, IntentChip, NeedsAttentionBadge } from "@/features/shared-wa/components/chips";
import { NameOrPhone } from "@/components/PhoneText";
import { MarkdownLite } from "@/features/shared-crm/components/MarkdownLite";
import { Pagination } from "@/features/shared-crm/components/Pagination";
import { TaskRow } from "@/features/shared-crm/components/TaskRow";
import { crm } from "@/features/shared-crm/i18n";
import type { AuditEntry, CompanyDetail, Contact, MemoryDoc } from "@/features/shared-crm/types";
import { TaskDrawer } from "@/features/tasks/components/TaskDrawer";
import { useTasks } from "@/features/tasks/api";
import { errorMessage } from "@/lib/api/client";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

const tx = companiesText;

function ListSkeleton({ rows = 3 }: { rows?: number }) {
  const show = useDelayedFlag(true);
  if (!show) return null;
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-16 rounded-xl" />
      ))}
    </div>
  );
}

// --- contacts --------------------------------------------------------------------------------------------------

function ContactCard({ contact, onOpen }: { contact: Contact; onOpen: () => void }) {
  const channels = sortChannels(contact.channels ?? []);
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4" data-testid="contact-card">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <button type="button" onClick={onOpen} className="text-start font-semibold hover:underline" dir="auto">
            {contact.full_name}
          </button>
          <p className="text-sm text-muted-foreground" dir="auto">
            {contact.role ?? "—"}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {contact.is_decision_maker ? (
            <StatusChip tone="info" icon={Star} label={tx.contactsTab.decisionMaker} />
          ) : null}
          {contact.consent_status === "opted_out" ? (
            <StatusChip tone="bad" label={crm.consent.opted_out ?? ""} />
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onOpen}
            aria-label={`${crm.common.edit} ${contact.full_name}`}
          >
            <Pencil aria-hidden />
          </Button>
        </div>
      </div>
      {channels.length ? (
        <ul className="flex flex-col gap-1.5">
          {channels.map((ch) => (
            <li key={ch.id} className="flex flex-wrap items-center gap-2 text-sm">
              <ChannelKindChip kind={ch.kind} />
              <Ltr className="tabular">{channelDisplay(ch)}</Ltr>
              {isPhoneKind(ch.kind) ? <WaBadge channel={ch} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-muted-foreground">{crm.channels.empty}</p>
      )}
    </li>
  );
}

export function ContactsTab({ company }: { company: CompanyDetail }) {
  const [drawer, setDrawer] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const contacts = company.contacts ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => setDrawer({ open: true, id: null })}>
          <Plus aria-hidden />
          {tx.contactsTab.add}
        </Button>
      </div>
      {contacts.length ? (
        <ul className="grid gap-4 lg:grid-cols-2">
          {contacts.map((c) => (
            <ContactCard key={c.id} contact={c} onOpen={() => setDrawer({ open: true, id: c.id })} />
          ))}
        </ul>
      ) : (
        <EmptyState compact icon={UserRound} title={tx.contactsTab.empty} />
      )}
      <ContactDrawer
        open={drawer.open}
        onOpenChange={(o) => setDrawer((d) => ({ ...d, open: o }))}
        contactId={drawer.id}
        companyId={company.id}
        companyName={company.name}
        lockCompany
      />
    </div>
  );
}

// --- conversations ---------------------------------------------------------------------------------------------

export function ConversationsTab({ companyId }: { companyId: string }) {
  const convs = useCompanyConversations({ company_id: companyId });
  if (convs.isPending) return <ListSkeleton />;
  if (convs.isError) return <ErrorState error={convs.error} onRetry={() => void convs.refetch()} />;
  if (convs.data === null)
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
        {tx.conversationsTab.unavailable}
      </p>
    );
  if (!convs.data.length) return <EmptyState compact icon={MessageCircle} title={tx.conversationsTab.empty} />;
  return (
    <ul className="flex flex-col divide-y rounded-xl border bg-card" data-testid="company-conversations">
      {convs.data.map((c) => {
        const attention = c.needs_attention || c.intent === "suspected_opt_out";
        return (
          <li key={c.id} data-testid="company-conversation" data-attention={attention || undefined}>
            <Link
              to={`/inbox/${c.id}`}
              className="flex min-w-0 items-start gap-3 px-4 py-3 hover:bg-surface-2"
              aria-label={`${tx.conversationsTab.open}: ${c.contact_name ?? c.push_name ?? c.phone ?? ""}`}
            >
              <MessageCircle className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <NameOrPhone value={c.contact_name ?? c.push_name ?? c.phone ?? "—"} />
                  {c.phone && (c.contact_name || c.push_name) ? <Ltr className="text-meta font-normal text-muted-foreground tabular">{c.phone}</Ltr> : null}
                  {c.unread_count ? <StatusChip tone="warn" label={tx.conversationsTab.unread(formatNumber(c.unread_count))} /> : null}
                </p>
                <p className="line-clamp-1 text-sm text-muted-foreground" dir="auto">
                  {c.last_message?.body ?? "—"}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  {attention ? <NeedsAttentionBadge /> : null}
                  <ConversationStateChip state={c.state} />
                  {c.intent && c.intent !== "suspected_opt_out" ? <IntentChip intent={c.intent} /> : null}
                </div>
              </div>
              <RelativeTime value={c.last_activity_at} className="shrink-0 text-meta text-muted-foreground" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// --- deals -----------------------------------------------------------------------------------------------------

export function DealsTab({ company }: { company: CompanyDetail }) {
  const deals = useDeals({ company_id: company.id, page_size: 100, sort: "-updated_at" });
  const [creating, setCreating] = useState(false);
  const items = deals.data?.items ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          {tx.dealsTab.add}
        </Button>
      </div>
      {deals.isPending ? (
        <ListSkeleton />
      ) : deals.isError ? (
        <ErrorState error={deals.error} onRetry={() => void deals.refetch()} />
      ) : !items.length ? (
        <EmptyState compact icon={Handshake} title={tx.dealsTab.empty} />
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {items.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="company-deal">
              <Link to={`/deals/${d.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline" dir="auto">
                {d.title}
              </Link>
              <span className="rounded-sm bg-surface-2 px-2 py-0.5 text-meta">{d.stage_name ?? "—"}</span>
              {d.plan ? <span className="text-meta text-muted-foreground">{crm.plan[d.plan] ?? d.plan}</span> : null}
              <MoneySar value={d.value_sar} className="text-sm font-medium" />
              <StatusChip
                tone={d.status === "won" ? "ok" : d.status === "lost" ? "bad" : "info"}
                label={crm.dealStatus[d.status ?? "open"] ?? d.status ?? ""}
              />
            </li>
          ))}
        </ul>
      )}
      <DealFormDrawer
        open={creating}
        onOpenChange={setCreating}
        defaults={{ company_id: company.id, company_name: company.name }}
      />
    </div>
  );
}

// --- tasks -----------------------------------------------------------------------------------------------------

export function TasksTab({ company }: { company: CompanyDetail }) {
  const [showDone, setShowDone] = useState(false);
  const tasks = useTasks({
    company_id: company.id,
    status: showDone ? undefined : ["open"],
    page_size: 100,
    sort: "due_at",
  });
  const [drawer, setDrawer] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const items = tasks.data?.items ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={showDone} onCheckedChange={setShowDone} aria-label={tx.tasksTab.showDone} />
          {tx.tasksTab.showDone}
        </label>
        <Button onClick={() => setDrawer({ open: true, id: null })}>
          <Plus aria-hidden />
          {tx.tasksTab.add}
        </Button>
      </div>
      {tasks.isPending ? (
        <ListSkeleton />
      ) : tasks.isError ? (
        <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
      ) : !items.length ? (
        <EmptyState compact icon={ListTodo} title={tx.tasksTab.empty} />
      ) : (
        <div className="divide-y rounded-xl border bg-card px-4" data-testid="company-tasks">
          {items.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              showCompany={false}
              onOpen={(tk) => setDrawer({ open: true, id: tk.id })}
            />
          ))}
        </div>
      )}
      <TaskDrawer
        open={drawer.open}
        onOpenChange={(o) => setDrawer((d) => ({ ...d, open: o }))}
        taskId={drawer.id}
        defaults={{ company_id: company.id, company_name: company.name, kind: "followup" }}
      />
    </div>
  );
}

// --- memory ----------------------------------------------------------------------------------------------------

function MemoryNoteForm({ companyId, doc, onDone }: { companyId: string; doc?: MemoryDoc; onDone: () => void }) {
  const add = useAddCompanyMemory(companyId);
  const update = useUpdateMemoryDoc(companyId);
  const [title, setTitle] = useState(doc?.title ?? "");
  const [body, setBody] = useState(doc?.body_md ?? "");
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      setError(crm.common.required);
      return;
    }
    const done = {
      onSuccess: () => {
        toast.success(tx.memoryTab.saved);
        onDone();
      },
      onError: (err: unknown) => setError(errorMessage(err)),
    };
    if (doc) update.mutate({ id: doc.id, title: title.trim(), body_md: body }, done);
    else add.mutate({ title: title.trim(), body_md: body }, done);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-label={tx.memoryTab.add}>
      <Field label={tx.memoryTab.noteTitle} required>
        {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} className="bidi-auto" />}
      </Field>
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{tx.memoryTab.body}</span>
        <label className="flex items-center gap-2 text-meta text-muted-foreground">
          <Switch checked={preview} onCheckedChange={setPreview} aria-label={tx.memoryTab.preview} />
          {tx.memoryTab.preview}
        </label>
      </div>
      {preview ? (
        <div className="min-h-32 rounded-md border p-3">
          <MarkdownLite text={body} />
        </div>
      ) : (
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={8}
          aria-label={tx.memoryTab.body}
          className="font-mono text-sm bidi-auto"
        />
      )}
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={add.isPending || update.isPending}>
          {tx.memoryTab.save}
        </Button>
      </div>
    </form>
  );
}

export function MemoryTab({ companyId }: { companyId: string }) {
  const memory = useCompanyMemory(companyId);
  const [editing, setEditing] = useState<string | null>(null);
  if (memory.isPending) return <ListSkeleton />;
  if (memory.isError) return <ErrorState error={memory.error} onRetry={() => void memory.refetch()} />;
  if (memory.data === null)
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{tx.memoryTab.unavailable}</p>
    );
  const docs = memory.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{tx.memoryTab.hint}</p>
        {editing !== "new" ? (
          <Button onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {tx.memoryTab.add}
          </Button>
        ) : null}
      </div>
      {editing === "new" ? <MemoryNoteForm companyId={companyId} onDone={() => setEditing(null)} /> : null}
      {!docs.length && editing !== "new" ? <EmptyState compact icon={BookOpen} title={tx.memoryTab.empty} /> : null}
      {docs.map((doc) =>
        editing === doc.id ? (
          <MemoryNoteForm key={doc.id} companyId={companyId} doc={doc} onDone={() => setEditing(null)} />
        ) : (
          <Panel
            key={doc.id}
            title={<span dir="auto">{doc.title}</span>}
            actions={
              <>
                <span className="text-meta text-muted-foreground tabular">{tx.memoryTab.version(doc.version)}</span>
                <RelativeTime value={doc.updated_at} className="text-meta text-muted-foreground" />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setEditing(doc.id)}
                  aria-label={`${tx.memoryTab.edit} ${doc.title}`}
                >
                  <Pencil aria-hidden />
                </Button>
              </>
            }
          >
            <MarkdownLite text={doc.body_md} />
          </Panel>
        ),
      )}
    </div>
  );
}

// --- change history (admin) ------------------------------------------------------------------------------------

function show(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  return typeof v === "string" ? v : JSON.stringify(v);
}

function changedKeys(a: AuditEntry): string[] {
  const before = a.before_json ?? {};
  const after = a.after_json ?? {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );
}

export function AuditTab({ companyId }: { companyId: string }) {
  const [page, setPage] = useState(1);
  const audit = useAudit({ entity_type: "company", entity_id: companyId, page, limit: 50 });
  if (audit.isPending) return <ListSkeleton />;
  if (audit.isError) return <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />;
  const items = audit.data.items;
  if (!items.length) return <EmptyState compact icon={History} title={tx.auditTab.empty} />;
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-3">
        {items.map((a) => (
          <li key={a.id} className="rounded-xl border bg-card p-4" data-testid="audit-entry">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Ltr className="rounded-sm bg-surface-2 px-1.5 font-mono text-meta">{a.action}</Ltr>
              <span className="text-muted-foreground">{a.actor_name ?? "—"}</span>
              <time dateTime={a.at} className="text-meta text-muted-foreground">
                {formatDateTime(a.at)}
              </time>
            </p>
            {changedKeys(a).length ? (
              <table className="mt-2 w-full text-sm">
                <thead>
                  <tr className="text-meta text-muted-foreground">
                    <th scope="col" className="py-1 text-start font-semibold">
                      {tx.auditTab.field}
                    </th>
                    <th scope="col" className="py-1 text-start font-semibold">
                      {tx.auditTab.before}
                    </th>
                    <th scope="col" className="py-1 text-start font-semibold">
                      {tx.auditTab.after}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {changedKeys(a).map((k) => (
                    <tr key={k} className="border-t align-top">
                      <th scope="row" className="py-1 pe-3 text-start font-mono text-meta font-normal">
                        <Ltr>{k}</Ltr>
                      </th>
                      <td className="py-1 pe-3 break-all text-bad" dir="auto">
                        {show(a.before_json?.[k])}
                      </td>
                      <td className="py-1 break-all text-ok" dir="auto">
                        {show(a.after_json?.[k])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </li>
        ))}
      </ol>
      {audit.data.total > 50 ? (
        <Pagination page={page} pageSize={50} total={audit.data.total} onPageChange={setPage} />
      ) : null}
    </div>
  );
}
