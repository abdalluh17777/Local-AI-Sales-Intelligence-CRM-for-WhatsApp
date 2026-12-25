import { GitBranch, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useCreatePipeline, useDeletePipeline, usePipelines, useUpdatePipeline } from "@/features/deals/api";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { tp } from "@/features/settings/pipelines/i18n";
import { StageEditor } from "@/features/settings/pipelines/StageEditor";
import { useIsAdmin } from "@/features/shared-crm/api";
import { Field } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Pipeline } from "@/features/shared-crm/types";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

type DialogState = { mode: "create" } | { mode: "rename"; pipeline: Pipeline } | null;

function PipelineForm({ state, onDone }: { state: Exclude<DialogState, null>; onDone: (id?: string) => void }) {
  const create = useCreatePipeline();
  const update = useUpdatePipeline();
  const [name, setName] = useState(state.mode === "rename" ? state.pipeline.name : "");
  const [isDefault, setIsDefault] = useState(false);
  const [tried, setTried] = useState(false);
  const pending = create.isPending || update.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    const value = name.trim();
    if (!value) return;
    if (state.mode === "create") {
      create.mutate(
        { name: value, is_default: isDefault },
        {
          onSuccess: (p) => {
            toast.success(tp.created);
            onDone(p.id);
          },
        },
      );
    } else {
      update.mutate(
        { id: state.pipeline.id, name: value },
        {
          onSuccess: () => {
            toast.success(tp.renamed);
            onDone();
          },
        },
      );
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{state.mode === "create" ? tp.newPipeline : tp.renameTitle(state.pipeline.name)}</DialogTitle>
        <DialogDescription>{state.mode === "create" ? tp.newPipelineHint : tp.description}</DialogDescription>
      </DialogHeader>
      <Field label={tp.name} required error={tried && !name.trim() ? tp.nameRequired : undefined}>
        {(id) => (
          <Input id={id} value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} className="bidi-auto" />
        )}
      </Field>
      {state.mode === "create" ? (
        <label className="flex items-center justify-between gap-4 rounded-lg border p-3 text-sm font-medium">
          {tp.setAsDefault}
          <Switch checked={isDefault} onCheckedChange={setIsDefault} />
        </label>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onDone()} disabled={pending}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? crm.common.saving : state.mode === "create" ? tp.create : crm.common.save}
        </Button>
      </DialogFooter>
    </form>
  );
}

function PipelineRow({
  pipeline,
  selected,
  isAdmin,
  onSelect,
  onRename,
  onDelete,
}: {
  pipeline: Pipeline;
  selected: boolean;
  isAdmin: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const update = useUpdatePipeline();
  const count = pipeline.stages?.length ?? 0;
  return (
    <li
      className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-2.5 last:border-0", selected && "bg-brand-soft")}
      data-testid="pipeline-row"
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={tp.editStagesLabel(pipeline.name)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span className="truncate font-medium" dir="auto">
          {pipeline.name}
        </span>
        {pipeline.is_default ? <StatusChip tone="ok" icon={Star} label={tp.isDefault} /> : null}
        <span className="text-meta text-muted-foreground">{tp.stageCount(count)}</span>
      </button>
      {isAdmin ? (
        <span className="flex items-center gap-1">
          {!pipeline.is_default ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={update.isPending}
              aria-label={tp.makeDefaultLabel(pipeline.name)}
              onClick={() =>
                update.mutate(
                  { id: pipeline.id, is_default: true },
                  { onSuccess: () => toast.success(tp.madeDefault(pipeline.name)) },
                )
              }
            >
              <Star aria-hidden />
              {tp.makeDefault}
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" aria-label={`${tp.rename}: ${pipeline.name}`} onClick={onRename}>
            <Pencil aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tp.deletePipelineLabel(pipeline.name)}
            onClick={onDelete}
            className="text-bad hover:text-bad"
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      ) : null}
    </li>
  );
}

/** /settings/pipelines: pipelines (create, rename, default, delete) and the stage editor of the selected one. */
export default function PipelinesSettingsPage() {
  const isAdmin = useIsAdmin();
  const pipelines = usePipelines();
  const del = useDeletePipeline();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [deleting, setDeleting] = useState<Pipeline | null>(null);
  useNewRecordShortcut(() => setDialog({ mode: "create" }), isAdmin);

  const list = pipelines.data ?? [];
  const selected = list.find((p) => p.id === selectedId) ?? list.find((p) => p.is_default) ?? list[0];

  let body;
  if (pipelines.isPending) {
    body = (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  } else if (pipelines.isError) {
    body = <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />;
  } else if (!list.length) {
    body = (
      <EmptyState
        icon={GitBranch}
        title={tp.empty}
        description={tp.emptyHint}
        action={
          isAdmin ? (
            <Button onClick={() => setDialog({ mode: "create" })}>
              <Plus aria-hidden />
              {tp.newPipeline}
            </Button>
          ) : null
        }
      />
    );
  } else {
    body = (
      <>
        <section aria-labelledby="pipelines-list" className="flex flex-col rounded-xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h3 id="pipelines-list" className="text-title font-semibold">
              {tp.listTitle}
            </h3>
            {isAdmin ? (
              <Button size="sm" onClick={() => setDialog({ mode: "create" })}>
                <Plus aria-hidden />
                {tp.newPipeline}
              </Button>
            ) : null}
          </div>
          <ul>
            {list.map((p) => (
              <PipelineRow
                key={p.id}
                pipeline={p}
                selected={p.id === selected?.id}
                isAdmin={isAdmin}
                onSelect={() => setSelectedId(p.id)}
                onRename={() => setDialog({ mode: "rename", pipeline: p })}
                onDelete={() => setDeleting(p)}
              />
            ))}
          </ul>
        </section>
        {selected ? (
          <section aria-labelledby="pipeline-stages" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
            <div className="flex flex-col gap-1">
              <h3 id="pipeline-stages" className="text-title font-semibold">
                {tp.stagesTitle(selected.name)}
              </h3>
              {isAdmin ? <p className="text-sm text-muted-foreground">{tp.stagesHint}</p> : null}
            </div>
            <StageEditor key={selected.id} pipeline={selected} isAdmin={isAdmin} />
          </section>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby="pipelines-title" className="flex flex-col gap-4">
      <title>{`${tp.title} · ${ar.app.name}`}</title>
      <div className="flex flex-col gap-1">
        <h2 id="pipelines-title" className="text-section font-semibold">
          {tp.title}
        </h2>
        <p className="text-sm text-muted-foreground">{tp.description}</p>
      </div>
      {!isAdmin ? <AdminNotice /> : null}
      {body}

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="sm:max-w-md">
          {dialog ? (
            <PipelineForm
              key={dialog.mode === "rename" ? dialog.pipeline.id : "create"}
              state={dialog}
              onDone={(id) => {
                if (id) setSelectedId(id);
                setDialog(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={tp.deletePipelineTitle}
        description={deleting ? tp.deletePipelineBody(deleting.name) : undefined}
        confirmLabel={crm.common.delete}
        variant="danger"
        onConfirm={() =>
          deleting
            ? del.mutateAsync(deleting.id).then(() => {
                if (selectedId === deleting.id) setSelectedId(null);
                toast.success(tp.deleted);
              })
            : undefined
        }
      />
    </section>
  );
}
