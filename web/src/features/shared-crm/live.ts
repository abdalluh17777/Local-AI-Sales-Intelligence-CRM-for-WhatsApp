import { useQueryClient } from "@tanstack/react-query";

import { useLiveEvents } from "@/lib/live/hooks";

const ROOTS: Record<string, string[]> = {
  company: ["companies", "today"],
  contact: ["contacts", "companies"],
  deal: ["deals", "companies", "today"],
  quote: ["deals"],
  task: ["tasks", "today", "companies"],
  activity: ["activities", "companies"],
  attachment: ["attachments", "activities"],
  note: ["activities"],
  import: ["companies", "imports"],
  conversation: ["conversations", "today"],
  message: ["conversations", "today"],
};

/**
 * Keeps CRM screens fresh: a live event `company.updated`, `task.created`, `deal.won`… invalidates the matching
 * query roots (only queries on screen refetch). Mount once per CRM page.
 */
export function useCrmLiveRefresh() {
  const qc = useQueryClient();
  useLiveEvents("*", (_payload, event) => {
    const root = event.type.split(".")[0] ?? "";
    for (const key of ROOTS[root] ?? []) void qc.invalidateQueries({ queryKey: [key] });
  });
}
