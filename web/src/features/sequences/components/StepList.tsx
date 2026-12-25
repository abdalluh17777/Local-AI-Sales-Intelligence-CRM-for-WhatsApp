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
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, SimpleSelect, type Option } from "@/features/shared-wa/components/form";
import { st } from "@/features/sequences/i18n";
import { moveItem, type DraftStep, type StepProblems } from "@/features/sequences/model";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const t = st.steps;
type Dir = "up" | "down";

interface RowProps {
  step: DraftStep;
  index: number;
  count: number;
  options: Option[];
  problems?: StepProblems;
  showProblems: boolean;
  onPatch: (key: string, patch: Partial<DraftStep>) => void;
  onMove: (from: number, dir: Dir) => void;
  onRemove: (key: string) => void;
  /** Returns (and clears) a pending focus request for this step after a move. */
  takeFocus: (key: string) => Dir | null;
}

function StepRow({ step, index, count, options, problems, showProblems, onPatch, onMove, onRemove, takeFocus }: RowProps) {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({ id: step.key });
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const n = index + 1;

  // Moving a row re-inserts its DOM node, which drops focus: give it back to the move button that was pressed.
  useEffect(() => {
    const dir = takeFocus(step.key);
    if (!dir) return;
    const preferred = dir === "up" ? upRef.current : downRef.current;
    const other = dir === "up" ? downRef.current : upRef.current;
    (preferred && !preferred.disabled ? preferred : other)?.focus();
  });

  const delay = Number(step.delay_days);
  const summary = Number.isInteger(delay) && delay >= 0 ? t.summary(delay, step.relative_to, index === 0) : null;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative", isDragging && "z-10")}
      data-testid="step-row"
      data-step-index={index}
    >
      <div className={cn("flex gap-3 rounded-xl border bg-card p-3", isDragging && "shadow-pop")}>
        <div className="flex flex-col items-center gap-1">
          <span
            className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-meta font-semibold text-brand tabular"
            aria-hidden
          >
            {formatNumber(n)}
          </span>
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={t.drag(n)}
            className="flex size-8 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:cursor-grabbing"
            data-testid="step-drag"
          >
            <GripVertical className="size-4" aria-hidden />
          </button>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t.step(n)}</h3>
            <div className="flex items-center gap-1">
              <Button
                ref={upRef}
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.moveUp(n)}
                title={t.moveUp(n)}
                disabled={index === 0}
                onClick={() => onMove(index, "up")}
              >
                <ArrowUp aria-hidden />
              </Button>
              <Button
                ref={downRef}
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.moveDown(n)}
                title={t.moveDown(n)}
                disabled={index === count - 1}
                onClick={() => onMove(index, "down")}
              >
                <ArrowDown aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="text-bad hover:text-bad"
                aria-label={t.remove(n)}
                title={t.remove(n)}
                onClick={() => onRemove(step.key)}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-[7rem_10rem_minmax(0,1fr)]">
            <Field label={t.delay} error={showProblems && problems?.delay ? t.delayInvalid : null}>
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  dir="ltr"
                  value={step.delay_days}
                  onChange={(e) => onPatch(step.key, { delay_days: e.target.value })}
                  aria-invalid={(showProblems && problems?.delay) || undefined}
                  className="tabular"
                  data-testid="step-delay"
                />
              )}
            </Field>
            <Field label={t.relativeTo}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={step.relative_to}
                  onChange={(v) => onPatch(step.key, { relative_to: v === "read" ? "read" : "send" })}
                  options={[
                    { value: "send", label: t.relative.send ?? "send" },
                    { value: "read", label: t.relative.read ?? "read" },
                  ]}
                  testId="step-relative"
                />
              )}
            </Field>
            <Field label={t.template} error={showProblems && problems?.template ? t.templateRequired : null}>
              {(id) => (
                <SimpleSelect
                  id={id}
                  value={step.template_id}
                  onChange={(v) => onPatch(step.key, { template_id: v })}
                  placeholder={t.templatePlaceholder}
                  options={options}
                  testId="step-template"
                />
              )}
            </Field>
          </div>
          {summary ? <p className="text-meta text-muted-foreground">{summary}</p> : null}
        </div>
      </div>
    </li>
  );
}

interface StepListProps {
  steps: DraftStep[];
  onChange: (steps: DraftStep[]) => void;
  options: Option[];
  problems: Record<string, StepProblems>;
  showProblems: boolean;
}

/** Vertical step builder (DESIGN.md 4.7): drag with pointer or keyboard (dnd-kit), or the up/down buttons. */
export function StepList({ steps, onChange, options, problems, showProblems }: StepListProps) {
  const focusRequest = useRef<{ key: string; dir: Dir } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const order = steps.map((s) => s.key);
  const numberOf = (id: string | number) => order.indexOf(String(id)) + 1;

  function patch(key: string, p: Partial<DraftStep>) {
    onChange(steps.map((s) => (s.key === key ? { ...s, ...p } : s)));
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= steps.length || from < 0 || from === to) return;
    onChange(moveItem(steps, from, to));
  }

  function moveByButton(from: number, dir: Dir) {
    const key = steps[from]?.key;
    if (key) focusRequest.current = { key, dir };
    move(from, dir === "up" ? from - 1 : from + 1);
  }

  function takeFocus(key: string): Dir | null {
    const req = focusRequest.current;
    if (!req || req.key !== key) return null;
    focusRequest.current = null;
    return req.dir;
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    move(order.indexOf(String(active.id)), order.indexOf(String(over.id)));
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => t.dnd.picked(numberOf(active.id)),
    onDragOver: ({ active, over }) => (over ? t.dnd.over(numberOf(active.id), numberOf(over.id)) : undefined),
    onDragEnd: ({ active, over }) => (over ? t.dnd.dropped(numberOf(active.id), numberOf(over.id)) : undefined),
    onDragCancel: ({ active }) => t.dnd.cancelled(numberOf(active.id)),
  };

  if (!steps.length) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t.empty}</p>;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t.dnd.instructions } }}
    >
      <SortableContext items={order} strategy={verticalListSortingStrategy}>
        <ol className="flex flex-col gap-3" aria-label={t.listLabel}>
          {steps.map((s, i) => (
            <StepRow
              key={s.key}
              step={s}
              index={i}
              count={steps.length}
              options={options}
              problems={problems[s.key]}
              showProblems={showProblems}
              onPatch={patch}
              onMove={moveByButton}
              onRemove={(key) => onChange(steps.filter((x) => x.key !== key))}
              takeFocus={takeFocus}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}
