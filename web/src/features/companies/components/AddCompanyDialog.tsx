import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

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
import { useCreateCompany } from "@/features/companies/api";
import { companiesText } from "@/features/companies/i18n";
import { Field, SimpleSelect } from "@/features/shared-crm/components/bits";
import type { AuditClass } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

const CLASSES: AuditClass[] = ["A1", "A2", "B", "C", "E", "X"];
const t = companiesText.addDialog;

const EMPTY = {
  name: "",
  city: "",
  type: "",
  website: "",
  phone: "",
  email: "",
  linkedin: "",
  cls: null as string | null,
  score: "",
};

export function AddCompanyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const create = useCreateCompany();
  const [v, setV] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const set = (k: keyof typeof EMPTY) => (value: string | null) => setV((old) => ({ ...old, [k]: value ?? "" }));

  function close(o: boolean) {
    if (!o) {
      setV(EMPTY);
      setError(null);
      setNameError(null);
    }
    onOpenChange(o);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!v.name.trim()) {
      setNameError(ar.validation.required);
      return;
    }
    const score = v.score.trim() === "" ? null : Number(v.score);
    if (score !== null && (Number.isNaN(score) || score < 0 || score > 100)) {
      setError(`${t.score}: ${ar.validation.number}`);
      return;
    }
    const opt = (s: string) => (s.trim() ? s.trim() : null);
    create.mutate(
      {
        name: v.name.trim(),
        city: opt(v.city),
        type: opt(v.type),
        website: opt(v.website),
        general_phone: opt(v.phone),
        general_email: opt(v.email),
        linkedin: opt(v.linkedin),
        audit_class: (v.cls as AuditClass | null) ?? null,
        fit_score: score,
      },
      {
        onSuccess: (company) => {
          toast.success(t.created);
          close(false);
          void navigate(`/companies/${company.id}`);
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{t.description}</DialogDescription>
        </DialogHeader>
        <form id="add-company" onSubmit={submit} className="grid gap-3 sm:grid-cols-2" noValidate>
          <Field label={t.name} required error={nameError} className="sm:col-span-2">
            {(id) => (
              <Input
                id={id}
                value={v.name}
                onChange={(e) => set("name")(e.target.value)}
                className="bidi-auto"
                autoFocus
              />
            )}
          </Field>
          <Field label={t.city}>
            {(id) => <Input id={id} value={v.city} onChange={(e) => set("city")(e.target.value)} />}
          </Field>
          <Field label={t.type}>
            {(id) => <Input id={id} value={v.type} onChange={(e) => set("type")(e.target.value)} />}
          </Field>
          <Field label={t.website}>
            {(id) => <Input id={id} type="url" value={v.website} onChange={(e) => set("website")(e.target.value)} />}
          </Field>
          <Field label={t.phone}>
            {(id) => <Input id={id} type="tel" value={v.phone} onChange={(e) => set("phone")(e.target.value)} />}
          </Field>
          <Field label={t.email}>
            {(id) => <Input id={id} type="email" value={v.email} onChange={(e) => set("email")(e.target.value)} />}
          </Field>
          <Field label={t.linkedin}>
            {(id) => <Input id={id} type="url" value={v.linkedin} onChange={(e) => set("linkedin")(e.target.value)} />}
          </Field>
          <Field label={t.class}>
            {(id) => (
              <SimpleSelect
                id={id}
                value={v.cls}
                onChange={set("cls")}
                noneLabel="—"
                options={CLASSES.map((c) => ({ value: c, label: c }))}
              />
            )}
          </Field>
          <Field label={t.score}>
            {(id) => (
              <Input
                id={id}
                type="number"
                min={0}
                max={100}
                value={v.score}
                onChange={(e) => set("score")(e.target.value)}
              />
            )}
          </Field>
          {error ? (
            <p role="alert" className="text-sm text-bad sm:col-span-2">
              {error}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            {ar.common.cancel}
          </Button>
          <Button type="submit" form="add-company" disabled={create.isPending}>
            {create.isPending ? ar.common.saving : t.submit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
