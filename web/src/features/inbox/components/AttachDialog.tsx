import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAttach } from "@/features/inbox/api";
import { ti } from "@/features/inbox/i18n";
import { CompanyPicker, ContactSelect, type PickedCompany } from "@/features/shared-wa/components/CompanyPicker";
import { Field } from "@/features/shared-wa/components/form";
import type { Conversation } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

/** Link an unknown-number conversation to a company and an existing or new contact (POST /attach). */
export function AttachDialog({ conversation, open, onOpenChange }: { conversation: Conversation; open: boolean; onOpenChange: (o: boolean) => void }) {
  const attach = useAttach(conversation.id);
  const [company, setCompany] = useState<PickedCompany | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const [name, setName] = useState(conversation.push_name ?? (conversation.is_unknown ? (conversation.ai_summary ?? "") : ""));
  const submit = () => {
    if (!company) return;
    attach.mutate(
      { company_id: company.id, contact_id: contactId, contact_name: contactId ? null : name.trim() || null },
      {
        onSuccess: () => {
          toast.success(ti.attachDone);
          onOpenChange(false);
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="attach-dialog">
        <DialogHeader>
          <DialogTitle>{ti.attachTitle}</DialogTitle>
          <DialogDescription>{ti.attachDescription}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Field label={ti.company} required>
            {(id) => (
              <CompanyPicker
                id={id}
                value={company}
                onChange={(c) => {
                  setCompany(c);
                  setContactId(null);
                }}
                testId="attach-company"
              />
            )}
          </Field>
          <Field label={ti.attachExisting}>
            {(id) => <ContactSelect id={id} companyId={company?.id} value={contactId} onChange={setContactId} testId="attach-contact" noneLabel={ti.newContactOption} />}
          </Field>
          {!contactId ? (
            <Field label={ti.newContactName}>
              {(id) => <Input id={id} dir="auto" value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
          ) : null}
          {attach.isError ? (
            <p role="alert" className="text-sm text-bad">
              {errorMessage(attach.error)}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {ar.common.cancel}
          </Button>
          <Button onClick={submit} disabled={!company || attach.isPending}>
            {attach.isPending ? ar.common.saving : ti.attach2}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
