import { ChevronDown, Clock, Eye, Inbox, ListTodo, TriangleAlert, UserRound, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { KpiTile } from "@/components/KpiTile";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ShiftPanel } from "@/features/shifts/components/ShiftPanel";
import type { SnoozePreset } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import { useSnoozeAction } from "@/features/shared-crm/snooze";
import type { Conversation, NewToContact, Task } from "@/features/shared-crm/types";
import { TaskDrawer } from "@/features/tasks/components/TaskDrawer";
import { useCompleteTask } from "@/features/tasks/api";
import { todayKpis, useToday, useTodayInbox } from "@/features/today/api";
import { CompanyCard, ConversationCard, TaskCard } from "@/features/today/components/TodayCards";
import { DigestCard } from "@/features/today/components/DigestCard";
import { useHiddenToday } from "@/features/today/hidden";
import { todayText } from "@/features/today/i18n";
import { formatNumber, formatPercent } from "@/lib/format";
import { useDelayedFlag, useStoredFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { useShortcut } from "@/lib/shortcuts/useShortcut";
import { cn } from "@/lib/utils";

/** The focused Today card's item key (cards carry data-today-key). */
function focusedKey(): string | null {
  const el = document.activeElement;
  return el instanceof HTMLElement ? (el.closest<HTMLElement>("[data-today-key]")?.dataset.todayKey ?? null) : null;
}

function cardElement(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-today-key="${CSS.escape(key)}"]`);
}

type LaneKey = "replies" | "due" | "overdue" | "fresh";
type Item =
  | { type: "conv"; key: string; conv: Conversation }
  | { type: "task"; key: string; task: Task }
  | { type: "company"; key: string; company: NewToContact };

interface LaneModel {
  key: LaneKey;
  title: string;
  icon: LucideIcon;
  items: Item[];
  status: "loading" | "unavailable" | "error" | "ready";
  empty: string;
  error?: unknown;
  onRetry?: () => void;
  more?: string;
}

function CollapsibleCard({ title, children }: { title: string; children: ReactNode }) {
  const [collapsed, setCollapsed] = useStoredFlag("salesai.today.shiftCollapsed", false);
  const bodyId = useId();
  return (
    <section aria-label={title} className="rounded-xl border bg-card">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <h2 className="flex items-center gap-2 text-title font-semibold">
          <Clock className="size-5 text-muted-foreground" aria-hidden />
          {title}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          aria-label={collapsed ? ar.shift.expand : ar.shift.collapse}
        >
          <ChevronDown className={cn("transition-transform", collapsed && "rotate-90 rtl:-rotate-90")} aria-hidden />
        </Button>
      </div>
      <div id={bodyId} hidden={collapsed} className="border-t px-4 py-4">
        {children}
      </div>
    </section>
  );
}

function LaneSkeleton() {
  const show = useDelayedFlag(true);
  if (!show) return null;
  return (
    <div className="flex flex-col gap-2" aria-hidden>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-24 rounded-xl" />
      ))}
    </div>
  );
}

function Lane({ lane, children }: { lane: LaneModel; children: ReactNode }) {
  const id = useId();
  const Icon = lane.icon;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3" data-testid={`lane-${lane.key}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={id} className="flex items-center gap-2 text-title font-semibold">
          <Icon className="size-5 text-muted-foreground" aria-hidden />
          {lane.title}
          <span className="rounded-sm bg-surface-2 px-1.5 text-meta font-semibold text-muted-foreground tabular">
            {lane.status === "ready" ? formatNumber(lane.items.length) : "—"}
          </span>
        </h2>
        {lane.more && lane.status === "ready" ? (
          <Link to={lane.more} className="text-meta text-muted-foreground hover:text-foreground hover:underline">
            {todayText.openAll}
          </Link>
        ) : null}
      </div>
      {lane.status === "loading" ? (
        <LaneSkeleton />
      ) : lane.status === "unavailable" ? (
        <div
          className="rounded-xl border border-dashed bg-card px-4 py-6 text-center"
          data-testid={`lane-${lane.key}-unavailable`}
        >
          <p className="text-sm text-muted-foreground">{todayText.unavailable}</p>
          {lane.key === "replies" ? <p className="mt-1 text-meta text-muted-foreground">{todayText.unavailableHint}</p> : null}
        </div>
      ) : lane.status === "error" ? (
        <ErrorState error={lane.error} onRetry={lane.onRetry} />
      ) : lane.items.length === 0 ? (
        <EmptyState compact icon={Icon} title={lane.empty} />
      ) : (
        <div className="flex flex-col gap-2">{children}</div>
      )}
    </section>
  );
}

/** اليوم: KPI strip, four keyboard-driven lanes, the AI digest and the shift panel (DESIGN.md 4.1, 7). */
export default function TodayPage() {
  useCrmLiveRefresh();
  const navigate = useNavigate();
  const today = useToday();
  const inbox = useTodayInbox();
  const complete = useCompleteTask();
  const snooze = useSnoozeAction();
  const { hidden, hide, clear } = useHiddenToday();
  const [selected, setSelected] = useState<string | null>(null);
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null);
  const [drawerTask, setDrawerTask] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const [inLanes, setInLanes] = useState(false);

  const data = today.data ?? null;
  const inboxData = inbox.data ?? null;
  const kpis = todayKpis(data, inboxData);
  const kpiLoading = today.isPending || inbox.isPending;

  const tiles: { key: string; label: string; value: number | null; format: (n: number) => string }[] = [
    { key: "awaiting", label: ar.today.kpis.awaitingReplies, value: kpis.awaitingReplies, format: formatNumber },
    { key: "followups", label: ar.today.kpis.followupsToday, value: kpis.followupsToday, format: formatNumber },
    { key: "overdue", label: ar.today.kpis.overdue, value: kpis.overdue, format: formatNumber },
    { key: "scheduled", label: ar.today.kpis.scheduledToday, value: kpis.scheduledToday, format: formatNumber },
    { key: "replyRate", label: ar.today.kpis.replyRate7d, value: kpis.replyRate7d, format: formatPercent },
  ];

  const todayStatus: LaneModel["status"] = today.isPending
    ? "loading"
    : today.isError
      ? "error"
      : data === null
        ? "unavailable"
        : "ready";
  const visible = (items: Item[]) => items.filter((i) => !hidden.has(i.key));
  const lanes: LaneModel[] = [
    {
      key: "replies",
      title: todayText.lanes.replies,
      icon: Inbox,
      status: inbox.isPending ? "loading" : inboxData === null ? "unavailable" : "ready",
      empty: todayText.empty.replies,
      items: visible((inboxData?.repliesWaiting ?? []).map((conv) => ({ type: "conv", key: `conv:${conv.id}`, conv }))),
      more: "/inbox",
    },
    {
      key: "due",
      title: todayText.lanes.due,
      icon: ListTodo,
      status: todayStatus,
      error: today.error,
      onRetry: () => void today.refetch(),
      empty: todayText.empty.due,
      items: visible((data?.dueTasks ?? []).map((task) => ({ type: "task", key: `task:${task.id}`, task }))),
      more: "/tasks",
    },
    {
      key: "overdue",
      title: todayText.lanes.overdue,
      icon: TriangleAlert,
      status: todayStatus,
      error: today.error,
      onRetry: () => void today.refetch(),
      empty: todayText.empty.overdue,
      items: visible((data?.overdue ?? []).map((task) => ({ type: "task", key: `task:${task.id}`, task }))),
      more: "/tasks",
    },
    {
      key: "fresh",
      title: todayText.lanes.fresh,
      icon: UserRound,
      status: todayStatus,
      error: today.error,
      onRetry: () => void today.refetch(),
      empty: todayText.empty.fresh,
      items: visible(
        (data?.newToContact ?? []).map((company) => ({
          type: "company",
          key: `company:${company.company_id}`,
          company,
        })),
      ),
      more: "/companies?audit_class=A1&audit_class=A2&lifecycle_stage=lead",
    },
  ];
  const readyLanes = lanes.filter((l) => l.status === "ready");
  const hiddenHere = [
    ...(inboxData?.repliesWaiting ?? []).map((c) => `conv:${c.id}`),
    ...(data?.dueTasks ?? []).map((t) => `task:${t.id}`),
    ...(data?.overdue ?? []).map((t) => `task:${t.id}`),
    ...(data?.newToContact ?? []).map((c) => `company:${c.company_id}`),
  ].filter((k) => hidden.has(k)).length;

  // Focus the card that took the place of a hidden/completed one once the lists re-render.
  useEffect(() => {
    if (!pendingFocus.current) return;
    const el = cardElement(pendingFocus.current);
    if (el) {
      el.focus();
      pendingFocus.current = null;
    }
  });

  function locate(key: string | null): { lane: LaneModel; index: number } | null {
    if (!key) return null;
    for (const lane of readyLanes) {
      const index = lane.items.findIndex((i) => i.key === key);
      if (index >= 0) return { lane, index };
    }
    return null;
  }

  function focusKey(key: string | undefined) {
    if (key) cardElement(key)?.focus();
  }

  function move(delta: number) {
    const at = locate(focusedKey());
    if (!at) {
      focusKey(readyLanes.find((l) => l.items.length)?.items[0]?.key);
      return;
    }
    const next = Math.min(at.lane.items.length - 1, Math.max(0, at.index + delta));
    focusKey(at.lane.items[next]?.key);
  }

  /** The neighbour that should get focus after `key` leaves its lane. */
  function neighbour(key: string): string | null {
    const at = locate(key);
    if (!at) return null;
    return at.lane.items[at.index + 1]?.key ?? at.lane.items[at.index - 1]?.key ?? null;
  }

  function itemOf(key: string | null): Item | null {
    const at = locate(key);
    return at ? (at.lane.items[at.index] ?? null) : null;
  }

  function open(item: Item) {
    if (item.type === "conv") void navigate(`/inbox/${item.conv.id}`);
    else if (item.type === "company") void navigate(`/companies/${item.company.company_id}`);
    else setDrawerTask(item.task.id);
  }

  function approve(item: Item) {
    if (item.type === "conv") void navigate(`/inbox/${item.conv.id}`);
    else if (item.type === "company")
      void navigate(`/campaigns/new?company_ids=${encodeURIComponent(item.company.company_id)}`);
    else {
      pendingFocus.current = neighbour(item.key);
      complete.mutate(item.task.id, { onSuccess: () => toast.success(crm.tasks.completed) });
    }
  }

  function hideItem(item: Item) {
    pendingFocus.current = neighbour(item.key);
    hide(item.key);
    toast(todayText.hiddenToast);
  }

  function snoozeTask(task: Task, preset: SnoozePreset) {
    setSnoozeFor(null);
    pendingFocus.current = neighbour(`task:${task.id}`);
    snooze(task, preset);
  }

  const focusedItem = () => itemOf(focusedKey());

  useShortcut("KeyJ", () => move(1));
  useShortcut("KeyK", () => move(-1));
  useShortcut("ArrowDown", () => move(1), { enabled: inLanes });
  useShortcut("ArrowUp", () => move(-1), { enabled: inLanes });
  useShortcut("Enter", () => {
    const item = focusedItem();
    if (item) open(item);
  });
  useShortcut("KeyA", () => {
    const item = focusedItem();
    if (item) approve(item);
  });
  useShortcut("KeyS", () => {
    const item = focusedItem();
    if (item) hideItem(item);
  });
  useShortcut("KeyZ", () => {
    const item = focusedItem();
    if (item?.type === "task") setSnoozeFor(item.task.id);
  });

  function renderItem(lane: LaneModel, item: Item, index: number) {
    const isSel = selected === item.key;
    const laneHasSel = lane.items.some((i) => i.key === selected);
    const common = {
      selected: isSel,
      tabIndex: isSel || (!laneHasSel && index === 0) ? 0 : -1,
      itemKey: item.key,
      onFocus: () => setSelected(item.key),
      onOpen: () => open(item),
      onApprove: () => approve(item),
      onHide: () => hideItem(item),
    };
    if (item.type === "conv") return <ConversationCard key={item.key} conv={item.conv} {...common} />;
    if (item.type === "company") return <CompanyCard key={item.key} company={item.company} {...common} />;
    return (
      <TaskCard
        key={item.key}
        task={item.task}
        {...common}
        snoozeOpen={snoozeFor === item.task.id}
        onSnoozeOpenChange={(o) => setSnoozeFor(o ? item.task.id : null)}
        onSnooze={(p) => snoozeTask(item.task, p)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={ar.today.title} description={ar.today.description} className="mb-0" />

      <section aria-label={ar.today.kpiLabel} className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        {tiles.map((t) => (
          <KpiTile
            key={t.key}
            label={t.label}
            loading={kpiLoading}
            unavailable={t.value === null}
            value={t.value !== null ? t.format(t.value) : undefined}
          />
        ))}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-meta text-muted-foreground">{todayText.laneKeys}</p>
        {hiddenHere > 0 ? (
          <Button variant="link" size="sm" className="h-auto p-0" onClick={clear}>
            <Eye aria-hidden />
            {todayText.hidden(hiddenHere)}
          </Button>
        ) : null}
      </div>

      <div
        className="grid gap-4 md:grid-cols-2 xl:grid-cols-4"
        data-testid="today-lanes"
        onFocus={() => setInLanes(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setInLanes(false);
        }}
      >
        {lanes.map((lane) => (
          <Lane key={lane.key} lane={lane}>
            {lane.items.map((item, i) => renderItem(lane, item, i))}
          </Lane>
        ))}
      </div>

      <DigestCard />

      <CollapsibleCard title={ar.shift.panelTitle}>
        <ShiftPanel />
      </CollapsibleCard>

      <TaskDrawer open={drawerTask !== null} onOpenChange={(o) => !o && setDrawerTask(null)} taskId={drawerTask} />
    </div>
  );
}
