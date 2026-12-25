import { ExternalLink, Loader2, MailWarning, Paperclip, Send, Settings, Sparkles, Upload } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";
import { useCurrentUser } from "@/features/auth/api";
import { crmKeys, uploadAttachment, useAttachments } from "@/features/shared-crm/api";
import { hardFlags, isEdited, softFlags } from "@/features/shared-wa/aiPolicy";
import { AiGateNotice, AiUnavailable, FlagChips } from "@/features/shared-wa/components/AiCard";
import { Field, SimpleSelect } from "@/features/shared-wa/components/form";
import { errorMessage } from "@/lib/api/client";

import { EMAIL_PURPOSES, fetchMailto, isNotConfigured, MAX_ATTACHMENTS, useEmailDraft, useSendEmail, type EmailPurpose } from "./api";
import { te } from "./i18n";

export interface EmailRecipient {
  email: string;
  /** Who it is: «محمد العتيبي (مدير المشاريع)» or «البريد العام للشركة». */
  label: string;
  contactId?: string | null;
}

export interface EmailContext {
  companyId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  recipients: EmailRecipient[];
  /** Prefill (an AI e-mail suggestion being used, with its flags for the offer policy). */
  initial?: { subject?: string; body?: string; suggestionId?: string | null; flags?: string[] | null } | null;
}

const OTHER = "__other";
/** Unicode isolates (LRI … PDI): an LTR island inside a plain string (select labels cannot hold <bdi>). */
const LRI = String.fromCharCode(0x2066);
const PDI = String.fromCharCode(0x2069);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * «بريد» dialog: recipient from the record's e-mail channels (or typed), purpose, «صياغة بالذكاء
 * الاصطناعي» (POST /api/email/draft), editable subject and body, attachments from the record, «إرسال»
 * (POST /api/email/send). Without SMTP settings the API answers 503 email_not_configured: the dialog then offers the
 * same message as a mailto: link (GET /api/email/mailto) for the PC's mail program.
 */
export function EmailDialog({ open, onOpenChange, ctx, onSent }: { open: boolean; onOpenChange: (o: boolean) => void; ctx: EmailContext; onSent?: (body: string) => void }) {
  const qc = useQueryClient();
  const isAdmin = useCurrentUser()?.role === "admin";
  const draft = useEmailDraft();
  const send = useSendEmail();
  const first = ctx.recipients[0];
  const [choice, setChoice] = useState<string>(first ? first.email : OTHER);
  const [other, setOther] = useState("");
  const [purpose, setPurpose] = useState<EmailPurpose>("followup");
  const [notes, setNotes] = useState("");
  const [subject, setSubject] = useState(ctx.initial?.subject ?? "");
  const [body, setBody] = useState(ctx.initial?.body ?? "");
  const [suggestionId, setSuggestionId] = useState<string | null>(ctx.initial?.suggestionId ?? null);
  // Offer policy (shared-wa/aiPolicy.ts): the AI draft as written, its flags, and a draft that was held back.
  const [aiDraft, setAiDraft] = useState<{ body: string; flags: string[] } | null>(
    ctx.initial?.suggestionId ? { body: ctx.initial.body ?? "", flags: ctx.initial.flags ?? [] } : null,
  );
  const [heldFlags, setHeldFlags] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [submitted, setSubmitted] = useState(false);
  const [mailto, setMailto] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const entity = ctx.contactId && !ctx.companyId ? { type: "contact" as const, id: ctx.contactId } : ctx.companyId ? { type: "company" as const, id: ctx.companyId } : null;
  const attachments = useAttachments(entity?.type ?? "company", open ? entity?.id : undefined);

  const to = (choice === OTHER ? other : choice).trim();
  const contactId = ctx.recipients.find((r) => r.email === choice)?.contactId ?? ctx.contactId ?? null;
  const toError = submitted && !EMAIL_RE.test(to) ? te.invalidTo : null;
  const subjectError = submitted && !subject.trim() ? te.subjectRequired : null;
  const bodyError = submitted && !body.trim() ? te.bodyRequired : null;
  const draftGate = {
    blocked: false,
    gated: Boolean(aiDraft && softFlags(aiDraft.flags).length),
    editing: true,
    edited: aiDraft ? isEdited(aiDraft.body, body) : true,
  };
  /** A soft-flagged AI draft goes out only once its text was edited (the API answers 409 edit_required). */
  const mustEdit = draftGate.gated && !draftGate.edited;

  const runDraft = () => {
    if (!ctx.companyId) return;
    draft.mutate(
      { company_id: ctx.companyId, contact_id: contactId, purpose, instructions: notes.trim() || null },
      {
        onSuccess: (d) => {
          const hard = hardFlags(d.flags);
          if (hard.length) {
            // a forbidden phrase, an unsupported claim…: the draft is not offered (the API stored no suggestion)
            setHeldFlags(hard);
            setAiDraft(null);
            setSuggestionId(null);
            return;
          }
          setHeldFlags([]);
          if (d.subject) setSubject(d.subject);
          if (d.body) setBody(d.body);
          setSuggestionId(d.suggestionId);
          setAiDraft({ body: d.body, flags: d.flags });
          toast.success(te.drafted);
        },
      },
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!EMAIL_RE.test(to) || !subject.trim() || !body.trim() || mustEdit) return;
    setMailto(null);
    send.mutate(
      {
        to_email: to,
        subject: subject.trim(),
        body_text: body,
        attachment_ids: picked.slice(0, MAX_ATTACHMENTS),
        company_id: ctx.companyId ?? null,
        contact_id: contactId,
        suggestion_id: suggestionId,
      },
      {
        onSuccess: () => {
          toast.success(te.sent);
          onSent?.(body);
          onOpenChange(false);
        },
        onError: (err) => {
          if (isNotConfigured(err)) void fetchMailto(to, subject.trim(), body).then(setMailto);
        },
      },
    );
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !entity) return;
    setUploading(true);
    try {
      const att = await uploadAttachment(entity.type, entity.id, file);
      setPicked((p) => [...p, att.id]);
      void qc.invalidateQueries({ queryKey: crmKeys.attachments(entity.type, entity.id) });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const notConfigured = send.isError && isNotConfigured(send.error);
  // The address first, isolated (U+2066…U+2069) so it is never reordered or cut by the RTL label after it.
  const options = [...ctx.recipients.map((r) => ({ value: r.email, label: `${LRI}${r.email}${PDI} — ${r.label}` })), { value: OTHER, label: te.otherAddress }];

  return (
    <Dialog open={open} onOpenChange={(o) => !send.isPending && onOpenChange(o)}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" data-testid="email-dialog">
        <DialogHeader>
          <DialogTitle>{te.title}</DialogTitle>
          <DialogDescription>{te.description}</DialogDescription>
        </DialogHeader>
        <form id="email-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={te.to} error={toError} hint={ctx.recipients.length ? undefined : te.noAddresses}>
              {(id) =>
                ctx.recipients.length ? (
                  <div className="flex flex-col gap-2">
                    <SimpleSelect id={id} value={choice} onChange={(v) => setChoice(v ?? OTHER)} options={options} testId="email-to" />
                    {choice === OTHER ? (
                      <Input dir="ltr" type="email" value={other} onChange={(e) => setOther(e.target.value)} placeholder={te.toPlaceholder} aria-label={te.to} data-testid="email-to-other" />
                    ) : null}
                  </div>
                ) : (
                  <Input id={id} dir="ltr" type="email" value={other} onChange={(e) => setOther(e.target.value)} placeholder={te.toPlaceholder} data-testid="email-to-other" />
                )
              }
            </Field>
            <Field label={te.purpose}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={purpose}
                  onChange={(v) => setPurpose((EMAIL_PURPOSES as readonly string[]).includes(v ?? "") ? (v as EmailPurpose) : "followup")}
                  options={EMAIL_PURPOSES.map((p) => ({ value: p, label: te.purposes[p] ?? p }))}
                  testId="email-purpose"
                />
              )}
            </Field>
          </div>
          <Field label={te.notes}>
            {(id) => <Input id={id} dir="auto" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={te.notesPlaceholder} />}
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={runDraft}
              disabled={draft.isPending || !ctx.companyId}
              title={ctx.companyId ? undefined : te.draftNeedsCompany}
              data-testid="email-draft"
            >
              {draft.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              {draft.isPending ? te.drafting : te.draft}
            </Button>
            {suggestionId || (draft.isSuccess && (draft.data.subject || draft.data.body)) ? (
              <span className="inline-flex items-center gap-1 rounded-sm bg-brand-soft px-2 py-0.5 text-meta text-brand">
                <Sparkles className="size-3.5" aria-hidden />
                {te.aiBadge}
              </span>
            ) : null}
          </div>
          {draft.isError ? <AiUnavailable error={draft.error} onRetry={runDraft} /> : null}
          <Field label={te.subject} error={subjectError}>
            {(id) => <Input id={id} dir="auto" value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="email-subject" />}
          </Field>
          <Field label={te.body} error={bodyError}>
            {(id) => <Textarea id={id} dir="auto" rows={9} value={body} onChange={(e) => setBody(e.target.value)} className="leading-relaxed" data-testid="email-body" />}
          </Field>
          {heldFlags.length ? (
            <div className="flex flex-col gap-1.5" data-testid="email-draft-held">
              <AiGateNotice gate={{ blocked: true, gated: false, editing: false, edited: false }} />
              <FlagChips flags={heldFlags} />
            </div>
          ) : aiDraft && draftGate.gated ? (
            <div className="flex flex-col gap-1.5" data-testid="email-draft-flags">
              <FlagChips flags={aiDraft.flags} />
              <AiGateNotice gate={draftGate} editMessage={te.editDraftFirst} />
            </div>
          ) : null}
          {entity ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{te.attachments}</legend>
              {(attachments.data ?? []).length ? (
                <ul className="flex max-h-36 flex-col gap-1 overflow-y-auto rounded-lg border p-2">
                  {(attachments.data ?? []).map((a) => (
                    <li key={a.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={picked.includes(a.id)}
                          disabled={!picked.includes(a.id) && picked.length >= MAX_ATTACHMENTS}
                          onCheckedChange={(v) => setPicked((p) => (v === true ? [...p, a.id] : p.filter((x) => x !== a.id)))}
                          aria-label={a.file_name}
                        />
                        <Paperclip className="size-3.5 text-muted-foreground" aria-hidden />
                        <bdi dir="auto" className="truncate">
                          {a.file_name}
                        </bdi>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-muted-foreground">{te.noAttachments}</p>
              )}
              {picked.length >= MAX_ATTACHMENTS ? <p className="text-meta text-warn">{te.tooManyAttachments(MAX_ATTACHMENTS)}</p> : null}
              <div>
                <Button type="button" size="sm" variant="ghost" onClick={() => fileRef.current?.click()} disabled={uploading}>
                  {uploading ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
                  {uploading ? te.uploading : te.uploadNew}
                </Button>
                <input ref={fileRef} type="file" className="sr-only" aria-label={te.uploadNew} onChange={(e) => void onFile(e.target.files?.[0])} />
              </div>
            </fieldset>
          ) : null}
          {notConfigured ? (
            <div role="alert" className="flex flex-col gap-2 rounded-xl border border-warn/40 bg-warn-soft p-3 text-sm" data-testid="email-not-configured">
              <p className="flex items-center gap-2 font-semibold">
                <MailWarning className="size-4 text-warn" aria-hidden />
                {te.notConfiguredTitle}
              </p>
              <p>{te.notConfiguredBody}</p>
              <div className="flex flex-wrap gap-2">
                {mailto ? (
                  <Button asChild size="sm">
                    <a href={mailto} data-testid="mailto-link">
                      <ExternalLink aria-hidden />
                      {te.openInMailApp}
                    </a>
                  </Button>
                ) : (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
                )}
                {isAdmin ? (
                  <Button asChild size="sm" variant="outline" className="bg-card">
                    <Link to="/settings/email">
                      <Settings aria-hidden />
                      {te.configure}
                    </Link>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : send.isError ? (
            <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {errorMessage(send.error)}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={send.isPending}>
            {te.close}
          </Button>
          <Button type="submit" form="email-form" disabled={send.isPending || mustEdit} data-testid="email-send">
            {send.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send className="rtl:rotate-180" aria-hidden />}
            {send.isPending ? te.sending : te.send}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
