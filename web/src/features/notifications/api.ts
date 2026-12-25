import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import type { Notification, NotificationList } from "@/lib/api/contract";

export const notificationKeys = {
  all: ["notifications"] as const,
  unread: ["notifications", "unread"] as const,
};

/** Unread notifications (bell count = total). Live `notification` events keep it current between polls. */
export function useNotifications() {
  return useQuery({
    queryKey: notificationKeys.unread,
    queryFn: async ({ signal }) => {
      const data = await api.get<NotificationList | Notification[]>("/api/notifications", {
        query: { unread: 1 },
        signal,
      });
      if (Array.isArray(data)) return { items: data, total: data.length };
      const items = data?.items ?? [];
      return { items, total: data?.unread_count ?? data?.total ?? items.length };
    },
    refetchInterval: 120_000,
    meta: { silent: true },
  });
}

function removeFromUnread(old: NotificationList | undefined, id?: string): NotificationList | undefined {
  if (!old) return old;
  if (id === undefined) return { items: [], total: 0 };
  const items = old.items.filter((n) => n.id !== id);
  return { items, total: Math.max(0, old.total - (old.items.length - items.length)) };
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<void>(`/api/notifications/${encodeURIComponent(id)}/read`),
    onMutate: (id) => {
      qc.setQueryData<NotificationList>(notificationKeys.unread, (old) => removeFromUnread(old, id));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/api/notifications/read-all"),
    onMutate: () => {
      qc.setQueryData<NotificationList>(notificationKeys.unread, (old) => removeFromUnread(old));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

/** Insert a notification pushed over the live channel (no duplicate if the poll already has it). */
export function addLiveNotification(old: NotificationList | undefined, n: Notification): NotificationList {
  const items = old?.items ?? [];
  if (items.some((x) => x.id === n.id)) return old ?? { items, total: items.length };
  return { items: [n, ...items], total: (old?.total ?? items.length) + 1 };
}
