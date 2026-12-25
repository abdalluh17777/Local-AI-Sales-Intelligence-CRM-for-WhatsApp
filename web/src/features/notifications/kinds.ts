// Notification kinds published by the API (services/notifications.notify): an icon, a tone and an Arabic kind label
// for the bell list and the toasts, and a deep link used when a notification carries none.

import {
  Bell,
  CalendarClock,
  CircleCheck,
  CircleHelp,
  DatabaseBackup,
  KeyRound,
  ListOrdered,
  Megaphone,
  MessageCircle,
  MessageCircleWarning,
  PauseCircle,
  PlugZap,
  ShieldAlert,
  Sparkles,
  Unplug,
  Wifi,
  type LucideIcon,
} from "lucide-react";

import { ar } from "@/lib/i18n/ar";
import type { Tone } from "@/lib/status";

export interface KindMeta {
  icon: LucideIcon;
  tone: Tone;
  label: string;
  /** Where the notification leads when the API sent no link. */
  link: string | null;
}

const META: Record<string, Omit<KindMeta, "label">> = {
  "inbox.reply": { icon: MessageCircle, tone: "info", link: "/inbox" },
  "inbox.opt_out": { icon: ShieldAlert, tone: "bad", link: "/inbox?state=opted_out" },
  "inbox.opt_out_suspected": { icon: MessageCircleWarning, tone: "bad", link: "/inbox?intent=suspected_opt_out" },
  "campaign.launched": { icon: Megaphone, tone: "info", link: "/campaigns" },
  "campaign.paused": { icon: PauseCircle, tone: "warn", link: "/campaigns" },
  "campaign.completed": { icon: CircleCheck, tone: "ok", link: "/campaigns" },
  "campaign.unknown_delivery": { icon: CircleHelp, tone: "warn", link: "/campaigns" },
  "sequence.paused": { icon: ListOrdered, tone: "warn", link: "/sequences" },
  "followup.suggested": { icon: CalendarClock, tone: "info", link: "/tasks" },
  "task.assigned": { icon: CalendarClock, tone: "info", link: "/tasks" },
  "wa.connected": { icon: Wifi, tone: "ok", link: "/settings/whatsapp" },
  "wa.disconnected": { icon: Unplug, tone: "bad", link: "/settings/whatsapp" },
  "wa.logged_out": { icon: Unplug, tone: "bad", link: "/settings/whatsapp" },
  "wa.connecting_stuck": { icon: PlugZap, tone: "warn", link: "/settings/whatsapp" },
  "wa.gateway_secrets": { icon: KeyRound, tone: "bad", link: "/settings/whatsapp" },
  "backup.mirror_failed": { icon: DatabaseBackup, tone: "warn", link: "/settings/backup" },
  "ai.suggestion": { icon: Sparkles, tone: "info", link: "/inbox" },
};

const TONE_CLASS: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  neutral: "bg-surface-2 text-muted-foreground",
};

export function kindMeta(kind: string | null | undefined): KindMeta {
  const k = kind ?? "";
  const meta = META[k];
  return {
    icon: meta?.icon ?? Bell,
    tone: meta?.tone ?? "neutral",
    label: ar.notifications.kinds[k] ?? "",
    link: meta?.link ?? null,
  };
}

export const kindToneClass = (tone: Tone) => TONE_CLASS[tone];

/** The notification's own link, else the kind's default screen. */
export function notificationLink(n: { kind: string; link: string | null }): string | null {
  return n.link || kindMeta(n.kind).link;
}
