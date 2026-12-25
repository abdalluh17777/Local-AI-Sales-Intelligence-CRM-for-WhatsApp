import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { TextWithPhones } from "@/components/PhoneText";
import { addLiveNotification, notificationKeys } from "@/features/notifications/api";
import { kindMeta, notificationLink } from "@/features/notifications/kinds";
import { settingsKeys } from "@/features/settings/api";
import { shiftKeys } from "@/features/shifts/api";
import type { Notification, NotificationList } from "@/lib/api/contract";
import { ar } from "@/lib/i18n/ar";
import { useLiveEvents } from "@/lib/live/hooks";

/**
 * App-wide reactions to live events (types published by the API: notification, shift.*, settings.updated,
 * company.*, contact.*): notification toasts and bell count, shift and settings refresh. Renders nothing.
 */
export function LiveBridge() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useLiveEvents<Notification>("notification", (n) => {
    if (!n || typeof n !== "object") return;
    queryClient.setQueryData<NotificationList>(notificationKeys.unread, (old) => addLiveNotification(old, n));
    void queryClient.invalidateQueries({ queryKey: notificationKeys.all, refetchType: "none" });
    const link = notificationLink(n);
    const meta = kindMeta(n.kind);
    const Icon = meta.icon;
    const show = meta.tone === "bad" ? toast.error : meta.tone === "warn" ? toast.warning : toast;
    show(<TextWithPhones text={n.title} />, {
      id: `notification:${n.id}`,
      icon: <Icon className="size-4" aria-hidden />,
      description: n.body ? <TextWithPhones text={n.body} /> : undefined,
      action: link ? { label: ar.notifications.open, onClick: () => void navigate(link) } : undefined,
    });
  });

  useLiveEvents("*", (_payload, event) => {
    if (event.type.startsWith("shift.")) void queryClient.invalidateQueries({ queryKey: shiftKeys.all });
    else if (event.type === "settings.updated") void queryClient.invalidateQueries({ queryKey: settingsKeys.all });
  });

  return null;
}
