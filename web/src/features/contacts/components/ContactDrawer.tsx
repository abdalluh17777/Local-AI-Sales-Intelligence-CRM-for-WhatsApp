// Contact drawer (company page "جهات الاتصال" tab and the contacts screen).
//  - new contact: paste box (AI extraction, falls back to the manual form) + manual form → POST /api/contacts,
//    then the drawer switches to the new contact so channels can be added;
//  - existing contact: details form (PATCH), channel editor (normalised E.164, kind, primary, WhatsApp verify),
//    opt-out with a reason, timeline and files of the contact.

import { Ban, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useContact, useCreateContact, useDeleteContact, useOptOut, useUpdateContact } from "@/features/contacts/api";
import { PasteBox } from "@/features/contacts/components/PasteBox";
import { contactsText } from "@/features/contacts/i18n";
import { EmailButton } from "@/features/email/EmailButton";
import { emailRecipients } from "@/features/email/recipients";
import { AttachmentsPanel } from "@/features/shared-crm/components/Attachments";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import { ChannelEditor } from "@/features/shared-crm/components/ChannelEditor";
import { Drawer } from "@/features/shared-crm/components/Drawer";
import { CompanyPicker } from "@/features/shared-crm/components/Pickers";
import { Timeline } from "@/features/shared-crm/components/Timeline";
import { crm } from "@/features/shared-crm/i18n";
import type { ConsentStatus, Contact, ContactCreate } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatDate } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";

const t = contactsText.drawer;

interface FormValues {
  full_name: string;
  role: string;
  company_id: string | null;
  company_name: string | null;
  is_decision_maker: boolean;
  preferred_language: string | null;
  preferred_channel: string | null;
  preferred_time: string;
  consent_status: ConsentStatus;
  notes: string;
  first_channel: string;
}

function initialValues(contact: Contact | undefined, companyId: string | null, companyName: string | null): FormValues {
  return {
    full_name: contact?.full_name ?? "",
    role: contact?.role ?? "",
    company_id: contact?.company_id ?? companyId,
    company_name: contact?.company_name ?? companyName,
    is_decision_maker: contact?.is_decision_maker ?? false,
    preferred_language: contact?.preferred_language ?? null,
    preferred_channel: contact?.preferred_channel ?? null,
    preferred_time: contact?.preferred_time ?? "",
    consent_status: contact?.consent_status ?? "unknown",
    notes: contact?.notes ?? "",
    first_channel: "",
  };
}

function ContactForm({
  contact,
  companyId,
  companyName,
  lockCompany,
  formId,
  onSaved,
}: {
  contact?: Contact;
  companyId: string | null;
  companyName: string | null;
  lockCompany: boolean;
  formId: string;
  onSaved: (c: Contact) => void;
}) {
  const create = useCreateContact();
  const update = useUpdateContact();
  const [v, setV] = useState<FormValues>(() => initialValues(contact, companyId, companyName));
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof FormValues>(k: K, value: FormValues[K]) => setV((old) => ({ ...old, [k]: value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!v.full_name.trim()) {
      setNameError(ar.validation.required);
      return;
    }
    setNameError(null);
    setError(null);
    const body: ContactCreate = {
      full_name: v.full_name.trim(),
      role: v.role.trim() || null,
      company_id: v.company_id,
      is_decision_maker: v.is_decision_maker,
      preferred_language: v.preferred_language,
      preferred_channel: v.preferred_channel,
      preferred_time: v.preferred_time.trim() || null,
      consent_status: v.consent_status,
      notes: v.notes.trim() || null,
    };
    if (contact) {
      update.mutate(
        { id: contact.id, ...body },
        {
          onSuccess: (c) => {
            toast.success(t.saved);
            onSaved(c);
          },
          onError: (err) => setError(errorMessage(err)),
        },
      );
    } else {
      if (v.first_channel.trim()) body.channels = [{ value_raw: v.first_channel.trim(), is_primary: true }];
      create.mutate(body, {
        onSuccess: (c) => {
          toast.success(t.created);
          onSaved(c);
        },
        onError: (err) => setError(errorMessage(err)),
      });
    }
  }

  return (
    <form
      id={formId}
      onSubmit={submit}
      noValidate
      className="grid gap-3 sm:grid-cols-2"
      aria-label={contact ? t.editTitle : t.newTitle}
    >
      <Field label={t.fullName} required error={nameError} className="sm:col-span-2">
        {(id) => (
          <Input id={id} value={v.full_name} onChange={(e) => set("full_name", e.target.value)} className="bidi-auto" />
        )}
      </Field>
      <Field label={t.role}>
        {(id) => <Input id={id} value={v.role} onChange={(e) => set("role", e.target.value)} className="bidi-auto" />}
      </Field>
      <Field label={t.company}>
        {(id) =>
          lockCompany ? (
            <Input id={id} value={v.company_name ?? ""} readOnly className="bg-surface-2" />
          ) : (
            <CompanyPicker
              id={id}
              value={v.company_id}
              valueLabel={v.company_name}
              onChange={(cid, label) => setV((old) => ({ ...old, company_id: cid, company_name: label }))}
            />
          )
        }
      </Field>
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3 sm:col-span-2">
        <div>
          <Label htmlFor={`${formId}-dm`}>{t.decisionMaker}</Label>
          <p className="text-meta text-muted-foreground">{t.decisionMakerHint}</p>
        </div>
        <Switch
          id={`${formId}-dm`}
          checked={v.is_decision_maker}
          onCheckedChange={(c) => set("is_decision_maker", c)}
        />
      </div>
      <Field label={t.language}>
        {(id) => (
          <SimpleSelect
            id={id}
            value={v.preferred_language}
            onChange={(x) => set("preferred_language", x)}
            noneLabel="—"
            options={Object.entries(t.languages).map(([value, label]) => ({ value, label }))}
          />
        )}
      </Field>
      <Field label={t.channel}>
        {(id) => (
          <SimpleSelect
            id={id}
            value={v.preferred_channel}
            onChange={(x) => set("preferred_channel", x)}
            noneLabel="—"
            options={Object.entries(t.channels).map(([value, label]) => ({ value, label }))}
          />
        )}
      </Field>
      <Field label={t.time}>
        {(id) => (
          <Input
            id={id}
            value={v.preferred_time}
            onChange={(e) => set("preferred_time", e.target.value)}
            placeholder={t.timePlaceholder}
          />
        )}
      </Field>
      <Field label={t.consent}>
        {(id) => (
          <SimpleSelect
            id={id}
            value={v.consent_status}
            onChange={(x) => set("consent_status", (x ?? "unknown") as ConsentStatus)}
            options={["unknown", "implied_b2b", "opted_out"].map((value) => ({
              value,
              label: crm.consent[value] ?? value,
            }))}
          />
        )}
      </Field>
      {!contact ? (
        <Field label={t.firstChannel} className="sm:col-span-2" hint={crm.channels.valuePlaceholder}>
          {(id) => (
            <Input
              id={id}
              value={v.first_channel}
              onChange={(e) => set("first_channel", e.target.value)}
              className="bidi-auto"
            />
          )}
        </Field>
      ) : null}
      <Field label={t.notes} className="sm:col-span-2">
        {(id) => (
          <Textarea
            id={id}
            value={v.notes}
            onChange={(e) => set("notes", e.target.value)}
            rows={2}
            className="bidi-auto"
          />
        )}
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-bad sm:col-span-2">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function OptOutDialog({
  contact,
  open,
  onOpenChange,
}: {
  contact: Contact;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const optOut = useOptOut();
  const [reason, setReason] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t.optOutTitle}</DialogTitle>
          <DialogDescription>{t.optOutDescription}</DialogDescription>
        </DialogHeader>
        <Field label={t.optOutReason}>
          {(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} className="bidi-auto" />}
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {crm.common.cancel}
          </Button>
          <Button
            variant="destructive"
            disabled={optOut.isPending}
            onClick={() =>
              optOut.mutate(
                { id: contact.id, reason },
                {
                  onSuccess: () => {
                    toast.success(t.optOutDone);
                    onOpenChange(false);
                  },
                },
              )
            }
          >
            {t.optOut}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ContactDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Existing contact; null/undefined opens the quick-add form. */
  contactId?: string | null;
  /** Company of a new contact (fixed when `lockCompany`). */
  companyId?: string | null;
  companyName?: string | null;
  lockCompany?: boolean;
}

export function ContactDrawer({
  open,
  onOpenChange,
  contactId,
  companyId = null,
  companyName = null,
  lockCompany = false,
}: ContactDrawerProps) {
  // After creating a contact the drawer keeps showing it (to add channels).
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setCreatedId(null);
  }
  const id = contactId ?? createdId;
  const contact = useContact(id);
  const del = useDeleteContact();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [optOutOpen, setOptOutOpen] = useState(false);
  const formId = id ? `contact-form-${id}` : "contact-form-new";
  const c = contact.data;

  const footer = (
    <>
      {c ? (
        <div className="me-auto flex flex-wrap items-center gap-2">
          <EmailButton
            size="default"
            ctx={{ companyId: c.company_id, contactId: c.id, recipients: emailRecipients([c]) }}
          />
          {c.consent_status !== "opted_out" ? (
            <Button type="button" variant="outline" onClick={() => setOptOutOpen(true)}>
              <Ban aria-hidden />
              {t.optOut}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t.delete}
            title={t.delete}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ) : null}
      <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
        {crm.common.close}
      </Button>
      <Button type="submit" form={formId} disabled={Boolean(id) && !c}>
        {id ? t.save : t.create}
      </Button>
    </>
  );

  let body;
  if (!id) {
    body = (
      <div className="flex flex-col gap-4">
        <PasteBox
          companyId={companyId}
          onCreated={() => onOpenChange(false)}
          onUnavailable={() => document.querySelector<HTMLInputElement>(`#${formId} input`)?.focus()}
        />
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{contactsText.paste.manual}</h3>
          <ContactForm
            formId={formId}
            companyId={companyId}
            companyName={companyName}
            lockCompany={lockCompany}
            onSaved={(created) => setCreatedId(created.id)}
          />
        </div>
      </div>
    );
  } else if (contact.isPending) {
    body = (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  } else if (contact.isError || !c) {
    body = <ErrorState title={t.notFound} error={contact.error} onRetry={() => void contact.refetch()} />;
  } else {
    body = (
      <Tabs defaultValue="details" className="gap-4">
        <TabsList className="w-full">
          <TabsTrigger value="details">{t.sections.details}</TabsTrigger>
          <TabsTrigger value="timeline">{t.sections.timeline}</TabsTrigger>
          <TabsTrigger value="files">{t.sections.files}</TabsTrigger>
        </TabsList>
        <TabsContent value="details" className="flex flex-col gap-4">
          {c.consent_status === "opted_out" ? (
            <StatusChip tone="bad" icon={Ban} label={t.optedOut(formatDate(c.opted_out_at))} className="self-start" />
          ) : null}
          <ContactForm
            key={c.id}
            contact={c}
            formId={formId}
            companyId={c.company_id}
            companyName={c.company_name ?? null}
            lockCompany={false}
            onSaved={() => undefined}
          />
          <section aria-label={crm.channels.title} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">{crm.channels.title}</h3>
            <ChannelEditor contact={c} />
          </section>
        </TabsContent>
        <TabsContent value="timeline">
          <Timeline
            filter={{ contact_id: c.id }}
            logRefs={{ company_id: c.company_id, contact_id: c.id }}
            attachTo={{ entityType: "contact", entityId: c.id }}
          />
        </TabsContent>
        <TabsContent value="files">
          <AttachmentsPanel entityType="contact" entityId={c.id} />
        </TabsContent>
      </Tabs>
    );
  }

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title={c ? c.full_name : id ? t.editTitle : t.newTitle}
        description={c?.company_name ?? t.description}
        footer={footer}
        size="wide"
        testId="contact-drawer"
      >
        {body}
      </Drawer>
      {c ? (
        <>
          <OptOutDialog contact={c} open={optOutOpen} onOpenChange={setOptOutOpen} />
          <ConfirmDialog
            open={confirmDelete}
            onOpenChange={setConfirmDelete}
            title={t.delete}
            description={t.deleteQuestion(c.full_name)}
            variant="danger"
            confirmLabel={crm.common.delete}
            onConfirm={() =>
              del.mutateAsync(c.id).then(() => {
                toast.success(t.deleted);
                onOpenChange(false);
              })
            }
          />
        </>
      ) : null}
    </>
  );
}
