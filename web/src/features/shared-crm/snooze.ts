import type { KeyboardEvent } from "react";
import { toast } from "sonner";

import { snoozeUntil, type SnoozePreset } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import type { Task } from "@/features/shared-crm/types";
import { useSnoozeTask } from "@/features/tasks/api";
import { formatDateTime } from "@/lib/format";

export const SNOOZE_PRESETS: { key: SnoozePreset; label: string; digit: string }[] = [
  { key: "hour", label: crm.tasks.snoozeHour, digit: "1" },
  { key: "tomorrow", label: crm.tasks.snoozeTomorrow, digit: "2" },
  { key: "3days", label: crm.tasks.snooze3Days, digit: "3" },
];

/** onKeyDown for a menu content: digits 1–3 pick a snooze preset. */
export function snoozeDigitHandler(onPick: (preset: SnoozePreset) => void) {
  return (e: KeyboardEvent) => {
    const p = SNOOZE_PRESETS.find(
      (x) => x.digit === e.key || `Digit${x.digit}` === e.code || `Numpad${x.digit}` === e.code,
    );
    if (p) {
      e.preventDefault();
      onPick(p.key);
    }
  };
}

/** Snooze a task through the API (POST /api/tasks/{id}/snooze) and toast the new time. */
export function useSnoozeAction() {
  const snooze = useSnoozeTask();
  return (task: Pick<Task, "id">, preset: SnoozePreset, onDone?: () => void) => {
    const until = snoozeUntil(preset);
    snooze.mutate(
      { id: task.id, until },
      {
        onSuccess: () => {
          toast.success(crm.tasks.snoozed(formatDateTime(until)));
          onDone?.();
        },
      },
    );
  };
}
