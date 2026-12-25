import { Bell, Check, CheckCheck } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TextWithPhones } from "@/components/PhoneText";
import { useMarkAllRead, useMarkRead, useNotifications } from "@/features/notifications/api";
import { kindMeta, kindToneClass, notificationLink } from "@/features/notifications/kinds";
import type { Notification } from "@/lib/api/contract";
import { formatNumber, formatRelative } from "@/lib/format";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

/** Bell with the unread count; the list marks items read and opens their link. */
export function NotificationsMenu() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { data } = useNotifications();
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const items = data?.items ?? [];
  const count = data?.total ?? 0;

  function openItem(n: Notification) {
    markRead.mutate(n.id);
    setOpen(false);
    const to = notificationLink(n);
    if (to) void navigate(to);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="relative" aria-label={ar.notifications.bell(count)}>
              <Bell className="size-5" strokeWidth={1.75} aria-hidden />
              {count > 0 ? (
                <span
                  data-testid="bell-count"
                  className="absolute -top-0.5 -end-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-bad px-1 text-[11px] leading-none font-semibold text-white tabular"
                >
                  {count > 99 ? "99+" : formatNumber(count)}
                </span>
              ) : null}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{ar.notifications.title}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-[min(380px,calc(100vw-2rem))] p-0">
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
          <h2 className="text-sm font-semibold">{ar.notifications.title}</h2>
          {items.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => markAll.mutate()}>
              <CheckCheck aria-hidden />
              {ar.notifications.markAllRead}
            </Button>
          ) : null}
        </div>
        {items.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{ar.notifications.empty}</p>
        ) : (
          <ScrollArea className="max-h-96">
            <ul className="flex flex-col py-1">
              {items.map((n) => {
                const meta = kindMeta(n.kind);
                const Icon = meta.icon;
                return (
                <li key={n.id} className="group flex items-start gap-1 px-2" data-testid="notification" data-kind={n.kind}>
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-2 text-start hover:bg-surface-2"
                  >
                    <span className={cn("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full", kindToneClass(meta.tone))}>
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="block truncate text-sm font-medium">
                        <TextWithPhones text={n.title} />
                      </span>
                      {n.body ? (
                        <span className="line-clamp-2 text-meta text-muted-foreground">
                          <TextWithPhones text={n.body} />
                        </span>
                      ) : null}
                      <span className="flex items-center gap-2 text-meta text-faint">
                        {meta.label ? <span data-testid="notification-kind">{meta.label}</span> : null}
                        <time dateTime={n.created_at}>{formatRelative(n.created_at)}</time>
                      </span>
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="mt-1"
                    onClick={() => markRead.mutate(n.id)}
                    aria-label={`${ar.notifications.markRead}: ${n.title}`}
                  >
                    <Check aria-hidden />
                  </Button>
                </li>
                );
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  );
}
