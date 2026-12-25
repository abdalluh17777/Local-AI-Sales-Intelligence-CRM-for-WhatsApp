import { ChevronRight, Lock, Plus, Save, Trash2, UserPlus } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useCreateSequence, useDeleteSequence, useSequence, useUpdateSequence } from "@/features/sequences/api";
import { EnrollDialog } from "@/features/sequences/components/EnrollDialog";
import { EnrollmentsPanel } from "@/features/sequences/components/EnrollmentsPanel";
import { StepList } from "@/features/sequences/components/StepList";
import { st } from "@/features/sequences/i18n";
import { draftOf, draftSignature, newStep, stepProblems, toPayload, type SequenceDraft } from "@/features/sequences/model";
import { useTemplateOptions } from "@/features/shared-wa/api";
import { Field, Panel, type Option } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Sequence } from "@/features/shared-wa/types";
import { errorMessage } from "@/lib/api/client";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

const s = ar.screens.sequences;
const b = st.builder;

function BackLink() {
  return (
    <Link
      to="/sequences"
      className="mb-2 inline-flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronRight className="size-4" aria-hidden />
      {b.back}
    </Link>
  );
}

/** «إيقاف عند الرد»: always on and locked (stop_on_reply cannot be turned off). */
function StopOnReply() {
  const id = useId();
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-surface-2 p-3" data-testid="stop-on-reply">
      <Switch id={id} checked disabled aria-readonly aria-describedby={`${id}-hint`} className="mt-1 disabled:opacity-100" />
      <div className="min-w-0">
        <Label htmlFor={id} className="inline-flex items-center gap-1.5">
          {st.steps.stopOnReply}
          <Lock className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="sr-only">({st.steps.locked})</span>
        </Label>
        <p id={`${id}-hint`} className="text-meta text-muted-foreground">
          {st.steps.stopOnReplyHint}
        </p>
      </div>
    </div>
  );
}

function SequenceBuilder({ sequence }: { sequence: Sequence | null }) {
  const navigate = useNavigate();
  const create = useCreateSequence();
  const update = useUpdateSequence();
  const del = useDeleteSequence();
  const templates = useTemplateOptions();
  const activeId = useId();
  const [baseline, setBaseline] = useState<SequenceDraft>(() => draftOf(sequence));
  const [draft, setDraft] = useState<SequenceDraft>(baseline);
  const [submitted, setSubmitted] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const [enrolling, setEnrolling] = useState(false);
  const leaving = useRef(false);
  const proceeding = useRef(false);

  const dirty = draftSignature(draft) !== draftSignature(baseline);
  const saving = create.isPending || update.isPending;
  const problems = stepProblems(draft.steps);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname,
  );

  const options = useMemo<Option[]>(() => {
    const list: Option[] = (templates.data ?? []).map((tpl) => ({
      value: tpl.id,
      label: `${tpl.name} — ${labelOf(wa.purpose, tpl.purpose)}`,
    }));
    const known = new Set(list.map((o) => o.value));
    for (const step of draft.steps) {
      if (step.template_id && !known.has(step.template_id)) {
        known.add(step.template_id);
        list.push({ value: step.template_id, label: step.template_name ?? step.template_id });
      }
    }
    return list;
  }, [templates.data, draft.steps]);

  function save() {
    setSubmitted(true);
    if (!draft.name.trim() || !draft.steps.length || Object.keys(problems).length || saving) return;
    setSaveError(null);
    const payload = toPayload(draft);
    if (!sequence) {
      create.mutate(payload, {
        onSuccess: (seq) => {
          toast.success(b.created);
          leaving.current = true;
          void navigate(`/sequences/${seq.id}`, { replace: true });
        },
        onError: setSaveError,
      });
      return;
    }
    const sent = draft;
    update.mutate(
      { id: sequence.id, patch: payload },
      {
        onSuccess: (seq) => {
          const next = draftOf(seq);
          setBaseline(next);
          setDraft((d) => (d === sent ? next : d));
          setSubmitted(false);
          toast.success(b.saved);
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
    if (!sequence) return;
    setDeleteError(null);
    try {
      await del.mutateAsync(sequence.id);
    } catch (err) {
      setDeleteError(err);
      throw err;
    }
    toast.success(b.deleted);
    leaving.current = true;
    void navigate("/sequences", { replace: true });
  }

  const nameError = submitted && !draft.name.trim() ? b.nameRequired : null;
  const stepsError = submitted && !draft.steps.length ? st.steps.atLeastOne : null;

  return (
    <div className="flex min-w-0 flex-col" onKeyDown={onKeyDown}>
      <BackLink />
      <PageHeader
        title={sequence ? baseline.name || s.title : b.newTitle}
        description={b.description}
        actions={
          <>
            {dirty ? (
              <span className="rounded-sm bg-warn-soft px-2 py-0.5 text-meta font-medium text-warn" data-testid="unsaved">
                {ar.common.unsavedChanges}
              </span>
            ) : null}
            {sequence ? (
              <Button
                variant="outline"
                onClick={() => {
                  setDeleteError(null);
                  setDeleting(true);
                }}
              >
                <Trash2 aria-hidden />
                {b.delete}
              </Button>
            ) : null}
            <Button onClick={save} disabled={saving || (Boolean(sequence) && !dirty)} data-testid="save-sequence">
              <Save aria-hidden />
              {saving ? b.saving : b.save}
            </Button>
          </>
        }
      />

      {saveError ? (
        <p role="alert" className="mb-4 rounded-xl border border-bad/30 bg-bad-soft p-3 text-sm text-bad" data-testid="save-error">
          {errorMessage(saveError)}
        </p>
      ) : null}

      <div className="flex max-w-3xl min-w-0 flex-col gap-4">
        <Panel title={b.detailsTitle}>
          <div className="flex flex-col gap-4">
            <Field label={b.name} required error={nameError}>
              {(id) => (
                <Input
                  id={id}
                  dir="auto"
                  value={draft.name}
                  maxLength={200}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  aria-invalid={Boolean(nameError) || undefined}
                />
              )}
            </Field>
            <Field label={b.descriptionLabel}>
              {(id) => (
                <Textarea
                  id={id}
                  dir="auto"
                  value={draft.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                  className="min-h-16"
                />
              )}
            </Field>
            <div className="flex items-start gap-3">
              <Switch
                id={activeId}
                checked={draft.is_active}
                onCheckedChange={(v) => setDraft((d) => ({ ...d, is_active: v }))}
                aria-describedby={`${activeId}-hint`}
                className="mt-1"
              />
              <div>
                <Label htmlFor={activeId}>{b.isActive}</Label>
                <p id={`${activeId}-hint`} className="text-meta text-muted-foreground">
                  {b.isActiveHint}
                </p>
              </div>
            </div>
          </div>
        </Panel>

        <Panel title={st.steps.title} description={st.steps.description} testId="steps-panel">
          <div className="flex flex-col gap-3">
            <StepList
              steps={draft.steps}
              onChange={(steps) => setDraft((d) => ({ ...d, steps }))}
              options={options}
              problems={problems}
              showProblems={submitted}
            />
            {stepsError ? (
              <p role="alert" className="text-meta text-bad">
                {stepsError}
              </p>
            ) : null}
            {templates.isSuccess && !templates.data.length ? (
              <p className="text-meta text-muted-foreground">{st.steps.noTemplates}</p>
            ) : null}
            <div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDraft((d) => ({ ...d, steps: [...d.steps, newStep()] }))}
                data-testid="add-step"
              >
                <Plus aria-hidden />
                {st.steps.add}
              </Button>
            </div>
            <StopOnReply />
          </div>
        </Panel>
      </div>

      {sequence ? (
        <div className="mt-6 min-w-0">
          <EnrollmentsPanel
            sequenceId={sequence.id}
            action={
              <Button size="sm" onClick={() => setEnrolling(true)} data-testid="open-enroll">
                <UserPlus aria-hidden />
                {b.enroll}
              </Button>
            }
          />
          <EnrollDialog open={enrolling} onOpenChange={setEnrolling} sequenceId={sequence.id} />
        </div>
      ) : null}

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={b.deleteTitle}
        description={b.deleteBody}
        confirmLabel={b.delete}
        variant="danger"
        onConfirm={confirmDelete}
      >
        {deleteError ? (
          <p role="alert" className="rounded-lg bg-bad-soft p-2 text-sm text-bad" data-testid="delete-error">
            {errorMessage(deleteError)}
          </p>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open && !proceeding.current && blocker.state === "blocked") blocker.reset();
        }}
        title={ar.common.unsavedChanges}
        description={b.leaveBody}
        confirmLabel={b.leave}
        variant="danger"
        onConfirm={() => {
          proceeding.current = true;
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </div>
  );
}

/** /sequences/new and /sequences/:id: vertical step builder (DESIGN.md 4.7), enroll dialog, enrollments. */
export default function SequenceBuilderPage() {
  const { id } = useParams();
  const query = useSequence(id);
  const showSkeleton = useDelayedFlag(Boolean(id) && query.isPending);
  if (!id) return <SequenceBuilder key="new" sequence={null} />;
  if (query.isPending || query.isError) {
    return (
      <div className="flex min-w-0 flex-col">
        <BackLink />
        <PageHeader title={s.title} description={s.description} />
        {query.isError ? (
          <ErrorState title={b.loadFailed} error={query.error} onRetry={() => void query.refetch()} />
        ) : showSkeleton ? (
          <div className="flex max-w-3xl flex-col gap-4" aria-busy>
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        ) : null}
      </div>
    );
  }
  return <SequenceBuilder key={id} sequence={query.data} />;
}
