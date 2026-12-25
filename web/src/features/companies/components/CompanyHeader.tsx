// Company page header (DESIGN 4.3): inline-editable name, class badge and score, lifecycle stage, owner, tags,
// quick actions (website, phone, e-mail, LinkedIn), the suggested action from the research, archive.

import { Archive, ArchiveRestore, ArrowRight, Check, Globe, Link2, Pencil, Phone, Target, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ClassBadge } from "@/components/ClassBadge";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useArchiveCompany, useUpdateCompany } from "@/features/companies/api";
import { companiesText } from "@/features/companies/i18n";
import { EmailButton } from "@/features/email/EmailButton";
import { emailRecipients } from "@/features/email/recipients";
import { useAssignTags } from "@/features/shared-crm/api";
import { SimpleSelect } from "@/features/shared-crm/components/bits";
import { UserPicker } from "@/features/shared-crm/components/Pickers";
import { TagsEditor } from "@/features/shared-crm/components/TagsEditor";
import { crm } from "@/features/shared-crm/i18n";
import { suggestedAction } from "@/features/shared-crm/research";
import type { CompanyDetail, LifecycleStage } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";

const t = companiesText.page;
const STAGES = ["lead", "contacted", "qualified", "opportunity", "customer", "lost", "excluded"];

function NameEditor({ company }: { company: CompanyDetail }) {
  const update = useUpdateCompany();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(company.name);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(ar.validation.required);
      return;
    }
    if (name.trim() === company.name) {
      setEditing(false);
      return;
    }
    update.mutate(
      { id: company.id, name: name.trim() },
      {
        onSuccess: () => {
          setEditing(false);
          toast.success(crm.common.updated);
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  if (!editing) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="min-w-0 text-page font-semibold break-words" dir="auto">
          {company.name}
        </h1>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t.editName}
          title={t.editName}
          onClick={() => {
            setName(company.name);
            setError(null);
            setEditing(true);
          }}
        >
          <Pencil aria-hidden />
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <h1 className="sr-only">{company.name}</h1>
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setEditing(false);
          }
        }}
        aria-label={t.nameLabel}
        className="h-10 max-w-xl min-w-64 flex-1 text-title font-semibold bidi-auto"
        autoFocus
      />
      <Button type="submit" size="icon" aria-label={crm.common.save} disabled={update.isPending}>
        <Check aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={crm.common.cancel}
        onClick={() => setEditing(false)}
      >
        <X aria-hidden />
      </Button>
      {error ? (
        <p role="alert" className="w-full text-sm text-bad">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function QuickAction({
  href,
  icon: Icon,
  label,
  value,
  external,
}: {
  href: string;
  icon: typeof Globe;
  label: string;
  value: string;
  external?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="outline" size="sm" asChild>
          <a
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noreferrer" : undefined}
            aria-label={`${label}: ${value}`}
          >
            <Icon aria-hidden />
            {label}
          </a>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <Ltr>{value}</Ltr>
      </TooltipContent>
    </Tooltip>
  );
}

export function CompanyHeader({ company }: { company: CompanyDetail }) {
  const update = useUpdateCompany();
  const archive = useArchiveCompany();
  const assign = useAssignTags();
  const action = suggestedAction(company);
  const website = company.website
    ? /^https?:\/\//i.test(company.website)
      ? company.website
      : `https://${company.website}`
    : null;

  return (
    <header className="flex flex-col gap-4" data-testid="company-header">
      <title>{`${company.name} · ${ar.app.name}`}</title>
      <Link
        to="/companies"
        className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowRight className="size-4 ltr:rotate-180" aria-hidden />
        {t.back}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <NameEditor key={company.name} company={company} />
            <ClassBadge value={company.audit_class} />
            {company.fit_score !== null ? (
              <span className="rounded-sm bg-surface-2 px-2 py-0.5 text-meta font-semibold tabular" title={t.score}>
                {t.score}: {formatNumber(Math.round(company.fit_score))}
              </span>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {[company.type, company.city, company.targeting_decision].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {website ? (
            <QuickAction href={website} icon={Globe} label={t.website} value={company.website ?? ""} external />
          ) : null}
          {company.general_phone ? (
            <QuickAction
              href={`tel:${company.general_phone}`}
              icon={Phone}
              label={t.call}
              value={company.general_phone}
            />
          ) : null}
          {company.linkedin ? (
            <QuickAction href={company.linkedin} icon={Link2} label={t.linkedin} value={company.linkedin} external />
          ) : null}
          <EmailButton
            ctx={{
              companyId: company.id,
              recipients: emailRecipients(company.contacts ?? [], company.general_email),
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              archive.mutate(
                { id: company.id, archived: !company.is_archived },
                { onSuccess: () => toast.success(crm.common.updated) },
              )
            }
            disabled={archive.isPending}
          >
            {company.is_archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
            {company.is_archived ? t.unarchive : t.archive}
          </Button>
        </div>
      </div>

      {company.is_archived ? <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t.archived}</p> : null}

      <div className="grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-[minmax(0,12rem)_minmax(0,14rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-meta text-muted-foreground" id="company-stage-label">
            {t.stage}
          </span>
          <SimpleSelect
            label={t.stage}
            value={company.lifecycle_stage}
            onChange={(v) => v && update.mutate({ id: company.id, lifecycle_stage: v as LifecycleStage })}
            options={STAGES.map((s) => ({ value: s, label: crm.lifecycle[s] ?? s }))}
            testId="company-stage"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-meta text-muted-foreground">{t.owner}</span>
          <UserPicker
            value={company.owner_user_id}
            onChange={(id) => update.mutate({ id: company.id, owner_user_id: id })}
            ariaLabel={t.owner}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-meta text-muted-foreground">{crm.tags.label}</span>
          <TagsEditor
            value={company.tags ?? []}
            onAdd={(tag) => assign.mutate({ entity_type: "company", entity_ids: [company.id], tag_ids: [tag.id] })}
            onRemove={(tag) =>
              assign.mutate({ entity_type: "company", entity_ids: [company.id], tag_ids: [tag.id], remove: true })
            }
          />
        </div>
      </div>

      {action ? (
        <div
          className="flex items-start gap-2 rounded-xl border border-brand/30 bg-brand-soft px-4 py-3"
          data-testid="suggested-action"
        >
          <Target className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
          <p className="text-sm">
            <span className="font-semibold">{t.suggested}: </span>
            <span dir="auto">{action}</span>
          </p>
        </div>
      ) : null}
    </header>
  );
}
