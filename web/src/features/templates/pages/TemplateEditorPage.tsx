import { Archive, ChevronRight, Save, Trash2 } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { errorDetail, hasCode } from "@/features/shared-wa/api";
import { Field, Panel, SimpleSelect } from "@/features/shared-wa/components/form";
import { wa } from "@/features/shared-wa/i18n";
import type { AuditClass, Template, TemplatePurpose } from "@/features/shared-wa/types";
import { optionsOf } from "@/features/shared-wa/utils";
import { useArchiveTemplate, useCreateTemplate, useDeleteTemplate, useTemplate, useUpdateTemplate, useValidateTemplate } from "@/features/templates/api";
import { AiTools } from "@/features/templates/components/AiTools";
import { BodyEditor } from "@/features/templates/components/BodyEditor";
import { PreviewPanel } from "@/features/templates/components/PreviewPanel";
import { SyntaxHelp } from "@/features/templates/components/SyntaxHelp";
import { VariantsPanel } from "@/features/templates/components/VariantsPanel";
import { tt } from "@/features/templates/i18n";
import {
  asErrors,
  CLASSES,
  draftOf,
  draftPatch,
  EMPTY_DRAFT,
  errorText,
  PURPOSES,
  sameDraft,
  type TemplateDraft,
} from "@/features/templates/model";
import { errorMessage } from "@/lib/api/client";
import { useDebouncedValue, useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

const s = ar.screens.templates;
const e = tt.editor;

function BackLink() {
  return (
    <Link
      to="/templates"
      className="mb-2 inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronRight className="size-4" aria-hidden />
      {e.back}
    </Link>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-hint`} className="mt-1" />
      <div className="min-w-0">
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-hint`} className="text-meta text-muted-foreground">
          {hint}
        </p>
      </div>
    </div>
  );
}

function EditorSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]" aria-busy>
      <div className="flex flex-col gap-4">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

/** The split editor (DESIGN.md 4.8): body and helpers at the start, live preview at the end (stacked under 1024 px). */
function TemplateEditor({ template }: { template: Template | null }) {
  const navigate = useNavigate();
  const create = useCreateTemplate();
  const update = useUpdateTemplate({ silent: true });
  const del = useDeleteTemplate();
  const archive = useArchiveTemplate();
  const bodyId = useId();
  const [baseline, setBaseline] = useState<TemplateDraft>(() => (template ? draftOf(template) : EMPTY_DRAFT));
  const [draft, setDraft] = useState<TemplateDraft>(baseline);
  const [submitted, setSubmitted] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const leaving = useRef(false);
  const proceeding = useRef(false);

  const debouncedBody = useDebouncedValue(draft.body, 400);
  const validation = useValidateTemplate(debouncedBody);
  const dirty = !sameDraft(draft, baseline);
  const saving = create.isPending || update.isPending;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    return dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname;
  });

  function set<K extends keyof TemplateDraft>(key: K, value: TemplateDraft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function save() {
    setSubmitted(true);
    if (!draft.name.trim() || !draft.body.trim() || saving) return;
    setSaveError(null);
    if (!template) {
      create.mutate(
        {
          name: draft.name.trim(),
          body: draft.body,
          channel: "whatsapp",
          purpose: draft.purpose,
          audience_class: draft.audience_class,
          requires_ai_hook: draft.requires_ai_hook,
          is_active: draft.is_active,
        },
        {
          onSuccess: (t) => {
            toast.success(e.created);
            leaving.current = true;
            void navigate(`/templates/${t.id}`, { replace: true });
          },
          onError: setSaveError,
        },
      );
      return;
    }
    const patch = draftPatch(draft, baseline);
    if (!Object.keys(patch).length) return;
    const sent = draft;
    update.mutate(
      { id: template.id, patch },
      {
        onSuccess: (t) => {
          const next = draftOf(t);
          setBaseline(next);
          setDraft((d) => (d === sent ? next : d));
          setSubmitted(false);
          toast.success(e.saved);
        },
        onError: setSaveError,
      },
    );
  }

  function onKeyDown(ev: KeyboardEvent<HTMLDivElement>) {
    if ((ev.ctrlKey || ev.metaKey) && ev.code === "KeyS") {
      ev.preventDefault();
      save();
    }
  }

  async function confirmDelete() {
    if (!template) return;
    setDeleteError(null);
    try {
      await del.mutateAsync(template.id);
    } catch (err) {
      setDeleteError(err);
      throw err;
    }
    toast.success(e.deleted);
    leaving.current = true;
    void navigate("/templates", { replace: true });
  }

  const nameError = submitted && !draft.name.trim() ? e.nameRequired : null;
  const bodyError = submitted && !draft.body.trim() ? tt.body.required : null;
  const invalidErrors = hasCode(saveError, "invalid_template")
    ? asErrors(errorDetail<{ errors: unknown }>(saveError).errors)
    : [];
  const vData = validation.data;

  return (
    <div className="flex min-w-0 flex-col" onKeyDown={onKeyDown}>
      <BackLink />
      <PageHeader
        title={template ? baseline.name || s.title : e.newTitle}
        description={e.description}
        actions={
          <>
            {dirty ? (
              <span className="rounded-sm bg-warn-soft px-2 py-0.5 text-meta font-medium text-warn" data-testid="unsaved">
                {ar.common.unsavedChanges}
              </span>
            ) : null}
            {template ? (
              <Button
                variant="outline"
                onClick={() => {
                  setDeleteError(null);
                  setDeleting(true);
                }}
              >
                <Trash2 aria-hidden />
                {e.delete}
              </Button>
            ) : null}
            <Button onClick={save} disabled={saving || (Boolean(template) && !dirty)} data-testid="save-template">
              <Save aria-hidden />
              {saving ? e.saving : e.save}
            </Button>
          </>
        }
      />

      {saveError ? (
        <div role="alert" className="mb-4 rounded-xl border border-bad/30 bg-bad-soft p-3 text-sm" data-testid="save-error">
          <p className="font-semibold text-bad">{invalidErrors.length ? e.invalid : errorMessage(saveError)}</p>
          {invalidErrors.length ? (
            <ul className="mt-1 flex list-disc flex-col gap-1 ps-5 text-foreground">
              {invalidErrors.map((x, i) => (
                <li key={i} dir="auto">
                  {errorText(x)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title={e.detailsTitle} testId="template-details">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={e.name} required error={nameError}>
                {(id) => (
                  <Input
                    id={id}
                    dir="auto"
                    value={draft.name}
                    onChange={(ev) => set("name", ev.target.value)}
                    maxLength={200}
                    aria-invalid={Boolean(nameError) || undefined}
                  />
                )}
              </Field>
              <Field label={e.channel}>{(id) => <Input id={id} value={e.channelValue} readOnly aria-readonly className="bg-surface-2" />}</Field>
              <Field label={e.purpose}>
                {(id) => (
                  <SimpleSelect
                    id={id}
                    value={draft.purpose}
                    onChange={(v) => set("purpose", (v ?? "opening") as TemplatePurpose)}
                    options={optionsOf(wa.purpose, PURPOSES)}
                    testId="template-purpose"
                  />
                )}
              </Field>
              <Field label={e.audienceClass}>
                {(id) => (
                  <SimpleSelect
                    id={id}
                    value={draft.audience_class}
                    onChange={(v) => set("audience_class", v as AuditClass | null)}
                    noneLabel={e.anyClass}
                    options={CLASSES.map((c) => ({ value: c, label: c }))}
                    testId="template-class"
                  />
                )}
              </Field>
            </div>
            <div className="mt-4 flex flex-col gap-3">
              <SwitchRow
                label={e.requiresAiHook}
                hint={
                  <>
                    تُولَّد قيمة <Ltr className="font-mono">{"{{ai_hook}}"}</Ltr> لكل مستلم قبل المراجعة
                  </>
                }
                checked={draft.requires_ai_hook}
                onChange={(v) => set("requires_ai_hook", v)}
              />
              <SwitchRow label={e.isActive} hint={e.isActiveHint} checked={draft.is_active} onChange={(v) => set("is_active", v)} />
            </div>
          </Panel>

          <Panel title={tt.body.title} testId="template-body-panel">
            <BodyEditor
              id={bodyId}
              value={draft.body}
              onChange={(v) => set("body", v)}
              purpose={draft.purpose}
              error={bodyError}
              validation={{
                data: vData,
                isFetching: validation.isFetching,
                isError: validation.isError,
                stale: debouncedBody !== draft.body,
              }}
            />
            <div className="mt-4 border-t pt-4">
              <AiTools
                body={draft.body}
                onBodyChange={(v) => set("body", v)}
                purpose={draft.purpose}
                placeholders={debouncedBody === draft.body ? (vData?.placeholders ?? []) : []}
                template={template}
                bodySaved={Boolean(template) && draft.body === baseline.body}
              />
            </div>
          </Panel>

          <SyntaxHelp />

          {template ? <VariantsPanel template={template} mainBody={draft.body} /> : null}
        </div>

        <div className={cn("flex min-w-0 flex-col gap-4 lg:sticky lg:top-4 lg:self-start")}>
          <PreviewPanel template={template} body={draft.body} purpose={draft.purpose} />
        </div>
      </div>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={e.deleteTitle}
        description={e.deleteBody}
        confirmLabel={e.delete}
        variant="danger"
        onConfirm={confirmDelete}
      >
        {deleteError ? (
          <p role="alert" className="rounded-lg bg-bad-soft p-2 text-sm text-bad" data-testid="delete-error">
            {errorMessage(deleteError)}
          </p>
        ) : null}
        {template && hasCode(deleteError, "template_in_use") ? (
          <div className="flex flex-col gap-2 rounded-lg border bg-surface-2 p-3 text-sm" data-testid="archive-offer">
            <p className="text-muted-foreground">{e.archiveHint}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={archive.isPending}
              onClick={() =>
                archive.mutate(template.id, {
                  onSuccess: () => {
                    toast.success(e.archived);
                    setDeleting(false);
                    leaving.current = true;
                    void navigate("/templates", { replace: true });
                  },
                  onError: (err) => setDeleteError(err),
                })
              }
            >
              <Archive aria-hidden />
              {e.archive}
            </Button>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open && !proceeding.current && blocker.state === "blocked") blocker.reset();
        }}
        title={ar.common.unsavedChanges}
        description={tt.editor.leaveBody}
        confirmLabel={tt.editor.leave}
        variant="danger"
        onConfirm={() => {
          proceeding.current = true;
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </div>
  );
}

/** /templates/new and /templates/:id. */
export default function TemplateEditorPage() {
  const { id } = useParams();
  const query = useTemplate(id);
  const showSkeleton = useDelayedFlag(Boolean(id) && query.isPending);
  if (!id) return <TemplateEditor key="new" template={null} />;
  if (query.isPending || query.isError) {
    return (
      <div className="flex min-w-0 flex-col">
        <BackLink />
        <PageHeader title={s.title} description={s.description} />
        {query.isError ? (
          <ErrorState title={e.loadFailed} error={query.error} onRetry={() => void query.refetch()} />
        ) : showSkeleton ? (
          <EditorSkeleton />
        ) : null}
      </div>
    );
  }
  return <TemplateEditor key={id} template={query.data} />;
}
