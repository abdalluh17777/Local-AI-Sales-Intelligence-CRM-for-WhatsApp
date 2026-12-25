import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, CircleCheck, CircleX, GripVertical, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAddStage, useDeleteStage, useReorderStages, useUpdateStage } from "@/features/deals/api";
import { tp } from "@/features/settings/pipelines/i18n";
import { moveItem, parseProbability, sortedStages, useApplyPipeline } from "@/features/settings/pipelines/stages";
import { Field } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Pipeline, Stage, StagePatch } from "@/features/shared-crm/types";
import { cn } from "@/lib/utils";

type Dir = "up" | "down";
type FocusRequest = { id: string; dir: Dir } | null;

interface RowProps {
  stage: Stage;
  index: number;
  count: number;
  pipelineId: string;
  onMove: (from: number, dir: Dir) => void;
  /** Returns (and clears) a pending focus request for this stage after a move. */
  takeFocus: (id: string) => Dir | null;
}

function StageFlags({ stage }: { stage: Stage }) {
  if (stage.is_won) return <StatusChip tone="ok" icon={CircleCheck} label={tp.wonChip} />;
  if (stage.is_lost) return <StatusChip tone="bad" icon={CircleX} label={tp.lostChip} />;
  return null;
}

/** One stage: inline name, probability and won/lost flags (mutually exclusive), move buttons, save, delete. */
function StageRow({ stage, index, count, pipelineId, onMove, takeFocus }: RowProps) {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({ id: stage.id });
  const update = useUpdateStage();
  const del = useDeleteStage();
  const apply = useApplyPipeline();
  const [name, setName] = useState(stage.name);
  const [prob, setProb] = useState(String(stage.probability));
  const [won, setWon] = useState(stage.is_won);
  const [lost, setLost] = useState(stage.is_lost);
  const [confirming, setConfirming] = useState(false);
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const wonId = useId();
  const lostId = useId();
  const n = index + 1;

  // Moving a row re-inserts its DOM node, which drops focus: give it back to the move button that was pressed.
  useEffect(() => {
    const dir = takeFocus(stage.id);
    if (!dir) return;
    const preferred = dir === "up" ? upRef.current : downRef.current;
    const other = dir === "up" ? downRef.current : upRef.current;
    (preferred && !preferred.disabled ? preferred : other)?.focus();
  });

  const probability = parseProbability(prob);
  const trimmed = name.trim();
  const valid = trimmed.length > 0 && probability !== null;
  const dirty =
    trimmed !== stage.name || probability !== stage.probability || won !== stage.is_won || lost !== stage.is_lost;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || !dirty || probability === null) return;
    const patch: StagePatch = {};
    if (trimmed !== stage.name) patch.name = trimmed;
    if (probability !== stage.probability) patch.probability = probability;
    if (won !== stage.is_won || lost !== stage.is_lost) {
      patch.is_won = won;
      patch.is_lost = lost;
    }
    update.mutate(
      { pipelineId, stageId: stage.id, ...patch },
      {
        onSuccess: (p) => {
          apply(p);
          toast.success(tp.stageSaved);
        },
      },
    );
  }

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("rounded-lg border bg-card p-2", isDragging && "relative z-10 shadow-md")}
      data-testid="stage-row"
      data-stage-id={stage.id}
    >
      <form onSubmit={save} className="flex flex-wrap items-center gap-2" noValidate>
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={tp.dragHandle(stage.name)}
          className="flex size-8 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:cursor-grabbing"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
        <span className="w-6 text-center text-meta text-muted-foreground tabular" aria-hidden>
          {n}
        </span>
        <Input
          aria-label={tp.stageName(n)}
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          className="bidi-auto h-8 min-w-36 flex-1"
        />
        <span className="flex items-center gap-1">
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            aria-label={tp.probability(n)}
            aria-invalid={probability === null || undefined}
            value={prob}
            onChange={(e) => setProb(e.target.value)}
            className="h-8 w-20 tabular"
          />
          <span className="text-meta text-muted-foreground" aria-hidden>
            %
          </span>
        </span>
        <span className="flex h-8 items-center gap-3 rounded-md border px-2.5">
          <span className="flex items-center gap-1.5">
            <Checkbox
              id={wonId}
              checked={won}
              aria-label={tp.wonLabel(n)}
              onCheckedChange={(v) => {
                setWon(v === true);
                if (v === true) setLost(false);
              }}
            />
            <Label htmlFor={wonId} className="text-sm font-normal">
              {tp.wonChip}
            </Label>
          </span>
          <span className="flex items-center gap-1.5">
            <Checkbox
              id={lostId}
              checked={lost}
              aria-label={tp.lostLabel(n)}
              onCheckedChange={(v) => {
                setLost(v === true);
                if (v === true) setWon(false);
              }}
            />
            <Label htmlFor={lostId} className="text-sm font-normal">
              {tp.lostChip}
            </Label>
          </span>
        </span>
        <span className="ms-auto flex items-center gap-1">
          <Button
            ref={upRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tp.moveUp(stage.name)}
            disabled={index === 0}
            onClick={() => onMove(index, "up")}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            ref={downRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tp.moveDown(stage.name)}
            disabled={index === count - 1}
            onClick={() => onMove(index, "down")}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button type="submit" size="sm" variant="outline" disabled={!dirty || !valid || update.isPending} aria-label={tp.saveStage(stage.name)}>
            {update.isPending ? crm.common.saving : crm.common.save}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tp.deleteStage(stage.name)}
            onClick={() => setConfirming(true)}
            className="text-bad hover:text-bad"
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      </form>
      {probability === null ? (
        <p role="alert" className="mt-1 ps-16 text-meta text-bad">
          {tp.invalidProbability}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={tp.deleteStageTitle}
        description={tp.deleteStageBody(stage.name)}
        confirmLabel={crm.common.delete}
        variant="danger"
        onConfirm={() =>
          del.mutateAsync({ pipelineId, stageId: stage.id }).then((p) => {
            apply(p);
            toast.success(tp.stageDeleted);
          })
        }
      />
    </li>
  );
}

function ReadOnlyStage({ stage, index }: { stage: Stage; index: number }) {
  return (
    <li className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2" data-testid="stage-row">
      <span className="w-6 text-center text-meta text-muted-foreground tabular">{index + 1}</span>
      <span className="flex-1 font-medium" dir="auto">
        {stage.name}
      </span>
      <span className="text-sm text-muted-foreground tabular">{stage.probability}%</span>
      <StageFlags stage={stage} />
    </li>
  );
}

function AddStageForm({ pipelineId }: { pipelineId: string }) {
  const add = useAddStage();
  const apply = useApplyPipeline();
  const [name, setName] = useState("");
  const [prob, setProb] = useState("0");
  const [tried, setTried] = useState(false);
  const probability = parseProbability(prob);
  const nameError = tried && !name.trim() ? tp.nameRequiredStage : undefined;
  const probError = probability === null ? tp.invalidProbability : undefined;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!name.trim() || probability === null) return;
    add.mutate(
      { pipelineId, name: name.trim(), probability, is_won: false, is_lost: false },
      {
        onSuccess: (p) => {
          apply(p);
          setName("");
          setProb("0");
          setTried(false);
          toast.success(tp.stageAdded);
        },
      },
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-start gap-3 rounded-lg border border-dashed p-3">
      <Field label={tp.newStageName} error={nameError} className="min-w-48 flex-1" hint={tp.newStageHint}>
        {(id) => <Input id={id} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} className="bidi-auto" />}
      </Field>
      <Field label={tp.newStageProbability} error={probError} className="w-36">
        {(id) => (
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            value={prob}
            onChange={(e) => setProb(e.target.value)}
            className="tabular"
          />
        )}
      </Field>
      <Button type="submit" className="mt-6" disabled={add.isPending}>
        <Plus aria-hidden />
        {tp.addStage}
      </Button>
    </form>
  );
}

/** Stages of one pipeline: drag (dnd-kit, pointer and keyboard) or move buttons → POST …/stages/reorder. */
export function StageEditor({ pipeline, isAdmin }: { pipeline: Pipeline; isAdmin: boolean }) {
  const server = sortedStages(pipeline);
  const reorder = useReorderStages();
  const apply = useApplyPipeline();
  const [pending, setPending] = useState<string[] | null>(null);
  const focusRequest = useRef<FocusRequest>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const byId = new Map(server.map((s) => [s.id, s]));
  const usePending = pending !== null && pending.length === server.length && pending.every((id) => byId.has(id));
  const order = usePending ? pending : server.map((s) => s.id);
  const stages = order.map((id) => byId.get(id)).filter((s): s is Stage => s !== undefined);
  const nameOf = (id: string | number) => byId.get(String(id))?.name ?? "";
  const posOf = (id: string | number) => order.indexOf(String(id)) + 1;

  function commitOrder(next: string[]) {
    setPending(next);
    reorder.mutate(
      { pipelineId: pipeline.id, stage_ids: next },
      {
        onSuccess: (p) => {
          apply(p);
          setPending(null);
          toast.success(tp.reordered, { id: "stage-reorder" });
        },
        onError: () => setPending(null),
      },
    );
  }

  function move(from: number, to: number) {
    if (reorder.isPending || to < 0 || to >= order.length || from < 0 || from === to) return;
    commitOrder(moveItem(order, from, to));
  }

  function moveByButton(from: number, dir: Dir) {
    const id = order[from];
    if (id) focusRequest.current = { id, dir };
    move(from, dir === "up" ? from - 1 : from + 1);
  }

  function takeFocus(id: string): Dir | null {
    const req = focusRequest.current;
    if (!req || req.id !== id) return null;
    focusRequest.current = null;
    return req.dir;
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    move(order.indexOf(String(active.id)), order.indexOf(String(over.id)));
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => tp.dnd.picked(nameOf(active.id)),
    onDragOver: ({ active, over }) => (over ? tp.dnd.over(nameOf(active.id), posOf(over.id)) : undefined),
    onDragEnd: ({ active, over }) => (over ? tp.dnd.dropped(nameOf(active.id), posOf(over.id)) : undefined),
    onDragCancel: ({ active }) => tp.dnd.cancelled(nameOf(active.id)),
  };

  if (!isAdmin) {
    return stages.length ? (
      <ol className="flex flex-col gap-2" aria-label={tp.stagesTitle(pipeline.name)}>
        {stages.map((s, i) => (
          <ReadOnlyStage key={s.id} stage={s} index={i} />
        ))}
      </ol>
    ) : (
      <p className="text-sm text-muted-foreground">{tp.stagesEmpty}</p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {stages.length ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{ announcements, screenReaderInstructions: { draggable: tp.dnd.instructions } }}
        >
          <SortableContext items={order} strategy={verticalListSortingStrategy}>
            <ol className="flex flex-col gap-2" aria-label={tp.stagesTitle(pipeline.name)}>
              {stages.map((s, i) => (
                <StageRow
                  key={`${s.id}:${s.name}:${s.probability}:${s.is_won}:${s.is_lost}`}
                  stage={s}
                  index={i}
                  count={stages.length}
                  pipelineId={pipeline.id}
                  onMove={moveByButton}
                  takeFocus={takeFocus}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      ) : (
        <p className="text-sm text-muted-foreground">{tp.stagesEmpty}</p>
      )}
      <AddStageForm pipelineId={pipeline.id} />
    </div>
  );
}
