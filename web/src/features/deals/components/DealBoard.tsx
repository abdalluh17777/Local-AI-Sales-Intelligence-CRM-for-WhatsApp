// Kanban of one pipeline (dnd-kit): a column per stage with count and SAR total, won/lost columns marked with an
// icon and a label. A card moves by dragging (pointer, or keyboard on its handle) or through its «نقل إلى…» menu;
// the move is optimistic and rolls back when the API refuses. Lost stages ask for a reason, won stages confirm.

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  defaultKeyboardCoordinateGetter,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { CalendarDays, CircleX, EllipsisVertical, GripVertical, Trophy } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useDealBoard, type BoardFilter } from "@/features/deals/api";
import { OwnerAvatar, PlanChip } from "@/features/deals/components/DealBits";
import { MoveDialogs } from "@/features/deals/components/StageDialogs";
import { columnTotals } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { useMoveFlow } from "@/features/deals/moveFlow";
import { MoneySar } from "@/features/shared-crm/components/bits";
import type { Board, Deal, Stage } from "@/features/shared-crm/types";
import { formatDate, formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/** Pointer: the column under the pointer; keyboard (no pointer): the column the card overlaps most. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

/** Arrow left/right jump a whole column (instead of 25 px steps); other keys keep dnd-kit's default. */
const columnKeys: KeyboardCoordinateGetter = (event, args) => {
  const { context, currentCoordinates } = args;
  const rect = context.collisionRect;
  if ((event.code === "ArrowLeft" || event.code === "ArrowRight") && rect) {
    event.preventDefault();
    const cols = [...context.droppableRects.entries()].sort(([, a], [, b]) => a.left - b.left);
    const center = rect.left + rect.width / 2;
    let index = context.over ? cols.findIndex(([id]) => id === context.over?.id) : -1;
    if (index < 0) index = cols.findIndex(([, r]) => center >= r.left && center <= r.left + r.width);
    const target = cols[index + (event.code === "ArrowRight" ? 1 : -1)];
    if (!target) return currentCoordinates;
    const [, r] = target;
    return { x: currentCoordinates.x + (r.left + r.width / 2 - center), y: currentCoordinates.y };
  }
  return defaultKeyboardCoordinateGetter(event, args);
};

function CardBody({ deal, handle, menu }: { deal: Deal; handle?: ReactNode; menu?: ReactNode }) {
  const custom = Boolean(deal.company_name) && deal.title !== dl.form.titlePlaceholder(deal.company_name ?? "");
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-1">
        {handle}
        <div className="min-w-0 flex-1 pt-0.5">
          <Link
            to={`/deals/${encodeURIComponent(deal.id)}`}
            className="line-clamp-2 text-sm font-semibold hover:underline"
            dir="auto"
            draggable={false}
          >
            {deal.company_name ?? deal.title}
          </Link>
          {custom ? (
            <p className="truncate text-meta text-muted-foreground" dir="auto" title={deal.title}>
              {deal.title}
            </p>
          ) : null}
        </div>
        {menu}
      </div>
      <div className="flex items-center justify-between gap-2">
        <PlanChip plan={deal.plan} />
        <MoneySar value={deal.value_sar} className="text-sm font-semibold" />
      </div>
      <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          {deal.probability !== null ? (
            <span className="tabular" title={dl.board.probability(deal.probability)}>
              <span className="sr-only">{dl.columns.probability} </span>
              {deal.probability}%
            </span>
          ) : null}
          <span className="flex min-w-0 items-center gap-1" title={deal.expected_close_on ? dl.board.expectedClose(formatDate(deal.expected_close_on)) : dl.board.noClose}>
            <CalendarDays className="size-3.5 shrink-0" aria-hidden />
            <span className="sr-only">{dl.columns.expectedClose} </span>
            <span className="tabular truncate">{deal.expected_close_on ? formatDate(deal.expected_close_on) : dl.board.noClose}</span>
          </span>
        </div>
        <OwnerAvatar name={deal.owner_name} />
      </div>
    </div>
  );
}

function MoveMenu({ deal, stages, onMove }: { deal: Deal; stages: Stage[]; onMove: (deal: Deal, stage: Stage) => void }) {
  return (
    // Non-modal: the won/lost dialog that a choice may open must not fight the menu's focus trap.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={dl.board.moveMenu(deal.title)}
          title={dl.board.moveTo}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <EllipsisVertical aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>{dl.board.moveTo}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {stages.map((s) => {
          const current = s.id === deal.stage_id;
          return (
            <DropdownMenuItem key={s.id} disabled={current} onSelect={() => onMove(deal, s)}>
              {s.is_won ? <Trophy className="text-ok" aria-hidden /> : s.is_lost ? <CircleX className="text-bad" aria-hidden /> : <span className="size-4" aria-hidden />}
              <span className="flex-1">{s.name}</span>
              {current ? <span className="text-meta text-muted-foreground">{dl.board.current}</span> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DealCard({ deal, stages, onMove }: { deal: Deal; stages: Stage[]; onMove: (deal: Deal, stage: Stage) => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: deal.id });
  return (
    <li
      ref={setNodeRef}
      {...listeners}
      data-testid="deal-card"
      data-deal-id={deal.id}
      className={cn("touch-manipulation rounded-lg border bg-card p-2.5 transition-opacity", isDragging && "opacity-40")}
    >
      <CardBody
        deal={deal}
        handle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            aria-roledescription={undefined}
            aria-label={dl.board.dragHandle(deal.title)}
            title={dl.board.dragHandle(deal.title)}
            data-testid="drag-handle"
            className="-ms-1 flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded-sm text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          >
            <GripVertical className="size-4" aria-hidden />
          </button>
        }
        menu={<MoveMenu deal={deal} stages={stages} onMove={onMove} />}
      />
    </li>
  );
}

function Column({ stage, deals, stages, onMove }: { stage: Stage; deals: Deal[]; stages: Stage[]; onMove: (deal: Deal, stage: Stage) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  const headingId = useId();
  const t = columnTotals(deals);
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      data-testid="board-column"
      data-stage-id={stage.id}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-xl border bg-surface-2/50 transition-shadow",
        stage.is_won && "border-ok/40",
        stage.is_lost && "border-bad/40",
        isOver && "ring-2 ring-primary",
      )}
    >
      <header className={cn("flex flex-col gap-1 rounded-t-xl border-b px-3 py-2", stage.is_won && "bg-ok-soft", stage.is_lost && "bg-bad-soft")}>
        <div className="flex items-center justify-between gap-2">
          <h2 id={headingId} className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            {stage.is_won ? <Trophy className="size-4 shrink-0 text-ok" aria-hidden /> : null}
            {stage.is_lost ? <CircleX className="size-4 shrink-0 text-bad" aria-hidden /> : null}
            <span className="truncate">{stage.name}</span>
          </h2>
          <span className="rounded-sm bg-card px-1.5 text-meta font-semibold" title={dl.board.count}>
            <span className="sr-only">{dl.board.count}: </span>
            <span className="tabular" data-testid="column-count">
              {formatNumber(t.count)}
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
          {stage.is_won ? (
            <span className="font-medium text-ok">{dl.board.wonColumn}</span>
          ) : stage.is_lost ? (
            <span className="font-medium text-bad">{dl.board.lostColumn}</span>
          ) : (
            <span className="tabular" title={dl.board.probability(stage.probability)}>
              {stage.probability}%
            </span>
          )}
          <span title={dl.board.total}>
            <span className="sr-only">{dl.board.total}: </span>
            <span data-testid="column-total">
              <MoneySar value={t.total} className="font-semibold text-foreground" />
            </span>
          </span>
        </div>
      </header>
      <ul className="flex min-h-24 flex-1 flex-col gap-2 p-2">
        {deals.length ? (
          deals.map((d) => <DealCard key={d.id} deal={d} stages={stages} onMove={onMove} />)
        ) : (
          <li className="flex flex-1 items-center justify-center rounded-lg border border-dashed px-2 py-6 text-center text-meta text-muted-foreground">
            {dl.board.emptyColumn}
          </li>
        )}
      </ul>
    </section>
  );
}

function BoardView({ board, status, filter }: { board: Board; status: Deal["status"] | null; filter: BoardFilter }) {
  const flow = useMoveFlow(filter);
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeys }),
  );

  const columns = board.stages.map((col) => ({
    stage: col.stage,
    deals: status ? col.deals.filter((d) => d.status === status) : col.deals,
  }));
  const stages = columns.map((c) => c.stage);
  const deals = new Map(columns.flatMap((c) => c.deals.map((d) => [d.id, d] as const)));
  const stageMap = new Map(stages.map((s) => [s.id, s]));
  const titleOf = (id: string | number) => deals.get(String(id))?.title ?? "";
  const stageName = (id: string | number) => stageMap.get(String(id))?.name ?? "";
  const active = activeId ? deals.get(activeId) : undefined;

  const announcements: Announcements = {
    onDragStart: ({ active: a }) => dl.board.announceStart(titleOf(a.id)),
    onDragOver: ({ active: a, over }) =>
      over ? dl.board.announceOver(titleOf(a.id), stageName(over.id)) : dl.board.announceOutside(titleOf(a.id)),
    onDragEnd: ({ active: a, over }) =>
      over ? dl.board.announceDrop(titleOf(a.id), stageName(over.id)) : dl.board.announceCancel(titleOf(a.id)),
    onDragCancel: ({ active: a }) => dl.board.announceCancel(titleOf(a.id)),
  };

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    if (!e.over) return;
    const deal = deals.get(String(e.active.id));
    const stage = stageMap.get(String(e.over.id));
    if (deal && stage) flow.request(deal, stage);
  }

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        accessibility={{ announcements, screenReaderInstructions: { draggable: dl.board.instructions } }}
        onDragStart={(e) => setActiveId(String(e.active.id))}
        onDragCancel={() => setActiveId(null)}
        onDragEnd={onDragEnd}
      >
        <div className="relative flex items-start gap-3 overflow-x-auto pb-3" data-testid="deal-board" aria-label={dl.board.label} role="group">
          {columns.map((c) => (
            <Column key={c.stage.id} stage={c.stage} deals={c.deals} stages={stages} onMove={flow.request} />
          ))}
        </div>
        <DragOverlay>
          {active ? (
            <div className="w-72 cursor-grabbing rounded-lg border bg-card p-2.5 shadow-lg">
              <CardBody deal={active} handle={<GripVertical className="mt-1.5 size-4 shrink-0 text-faint" aria-hidden />} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      <MoveDialogs flow={flow} />
    </>
  );
}

function BoardSkeleton() {
  return (
    <div className="flex gap-3 overflow-hidden" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex w-72 shrink-0 flex-col gap-2 rounded-xl border p-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ))}
    </div>
  );
}

/** Board totals line: open deals, their value and the probability-weighted value. */
function BoardSummary({ board }: { board: Board }) {
  const t = board.totals;
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground" title={dl.board.summary}>
      <span>
        {dl.board.openCount}: <span className="tabular font-semibold text-foreground">{formatNumber(t.open_count)}</span>
      </span>
      <span>
        {dl.board.openValue}: <MoneySar value={t.open_value_sar} className="font-semibold text-foreground" />
      </span>
      <span>
        {dl.board.weighted}: <MoneySar value={t.weighted_value_sar} className="font-semibold text-foreground" />
      </span>
    </p>
  );
}

export function DealBoard({ filter, status }: { filter: BoardFilter; status: Deal["status"] | null }) {
  const board = useDealBoard(filter);
  const showSkeleton = useDelayedFlag(board.isPending);
  if (board.isPending) return showSkeleton ? <BoardSkeleton /> : <div className="min-h-64" />;
  if (board.isError) return <ErrorState error={board.error} onRetry={() => void board.refetch()} />;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <BoardSummary board={board.data} />
      <BoardView board={board.data} status={status} filter={filter} />
    </div>
  );
}
