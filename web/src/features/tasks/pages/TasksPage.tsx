// المهام والتقويم (DESIGN 4.9): list, board and week views of the tasks, filters in the URL, ICS export and the
// task drawer (`n` opens a new task).

import { CalendarRange, Download, List, Plus, SquareKanban } from "lucide-react";
import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";

import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCurrentUser } from "@/features/auth/api";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import type { Task, TaskCreate } from "@/features/shared-crm/types";
import { tasksIcsUrl } from "@/features/tasks/api";
import { TaskBoardView } from "@/features/tasks/components/TaskBoardView";
import { TaskDrawer } from "@/features/tasks/components/TaskDrawer";
import { TaskFilters } from "@/features/tasks/components/TaskFilters";
import { TaskListView } from "@/features/tasks/components/TaskListView";
import { TaskWeekView } from "@/features/tasks/components/TaskWeekView";
import { CLEAR_FILTERS, dueAtDay, TASK_VIEWS, type TaskView } from "@/features/tasks/helpers";
import { tx } from "@/features/tasks/i18n";
import { useTaskUrlState } from "@/features/tasks/useTaskUrlState";
import { useDebouncedValue } from "@/lib/hooks";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

const VIEW_ICON = { list: List, board: SquareKanban, week: CalendarRange } as const;

interface DrawerState {
  open: boolean;
  taskId: string | null;
  defaults?: Partial<TaskCreate>;
}

export default function TasksPage() {
  useCrmLiveRefresh();
  const me = useCurrentUser();
  const state = useTaskUrlState();
  const [search] = useSearchParams();
  const q = useDebouncedValue(state.filters.q, 250);
  const [drawer, setDrawer] = useState<DrawerState>({ open: false, taskId: null });

  const openTask = useCallback((task: Task) => setDrawer({ open: true, taskId: task.id }), []);
  const openNew = useCallback((defaults?: Partial<TaskCreate>) => setDrawer({ open: true, taskId: null, defaults }), []);
  const addOnDay = useCallback((day: string) => openNew({ due_at: dueAtDay(day) }), [openNew]);
  const clearFilters = () => state.update(CLEAR_FILTERS);
  useNewRecordShortcut(() => openNew());

  const icsHref = tasksIcsUrl(state.filters.assignee);
  const views: { key: TaskView; label: string }[] = TASK_VIEWS.map((key) => ({ key, label: tx.views[key] }));

  return (
    <div className="flex flex-col">
      <PageHeader
        title={tx.title}
        description={tx.description}
        actions={
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline" asChild>
                  <a href={icsHref} download="salesai-tasks.ics" data-testid="tasks-ics">
                    <Download aria-hidden />
                    {tx.exportIcs}
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tx.exportIcsHint}</TooltipContent>
            </Tooltip>
            <Button onClick={() => openNew()}>
              <Plus aria-hidden />
              {tx.newTask}
            </Button>
          </>
        }
      />

      <Tabs
        value={state.view}
        onValueChange={(v) => {
          const view = TASK_VIEWS.find((x) => x === v) ?? "list";
          state.update({ view: view === "list" ? null : view }, { keepPage: true });
        }}
        className="gap-4"
      >
        <div className="flex flex-col gap-3">
          <TabsList aria-label={tx.views.label}>
            {views.map(({ key, label }) => {
              const Icon = VIEW_ICON[key];
              return (
                <TabsTrigger key={key} value={key} className="px-3">
                  <Icon aria-hidden />
                  {label}
                </TabsTrigger>
              );
            })}
          </TabsList>
          <TaskFilters state={state} me={me} />
        </div>

        <TabsContent value="list">
          <TaskListView state={state} q={q} onOpen={openTask} onNew={() => openNew()} onClearFilters={clearFilters} />
        </TabsContent>
        <TabsContent value="board">
          <TaskBoardView state={state} q={q} search={search} onOpen={openTask} />
        </TabsContent>
        <TabsContent value="week">
          <TaskWeekView state={state} q={q} onOpen={openTask} onAdd={addOnDay} />
        </TabsContent>
      </Tabs>

      <TaskDrawer
        open={drawer.open}
        onOpenChange={(open) => setDrawer((d) => ({ ...d, open }))}
        taskId={drawer.taskId}
        defaults={drawer.defaults}
      />
    </div>
  );
}
