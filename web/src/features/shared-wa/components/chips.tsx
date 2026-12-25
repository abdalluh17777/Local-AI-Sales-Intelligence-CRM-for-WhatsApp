// Status pieces for the screens. Status is never colour alone (DESIGN.md 1): every chip has an icon or dot and
// a label (visible or screen-reader only).

import { AlertCircle, Check, CheckCheck, Clock3, Loader2, MessageCircleWarning, Sparkles } from "lucide-react";

import { StatusChip, StatusDot } from "@/components/StatusDot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  CAMPAIGN_STATUS_TONE,
  COLOR_TONE,
  CONVERSATION_STATE_TONE,
  ENROLLMENT_TONE,
  INTENT_TONE,
  labelOf,
  RECIPIENT_STATUS_TONE,
  wa,
  WA_STATUS_TONE,
} from "@/features/shared-wa/i18n";
import type { PreflightReason } from "@/features/shared-wa/types";
import { cn } from "@/lib/utils";

/**
 * Message ticks (DESIGN.md 5): sending (a placeholder being sent right now) a spinning tick, queued amber clock, sent
 * one grey tick, delivered two grey ticks, read/played two blue ticks, failed red "!" with the reason in a tooltip.
 */
export function MessageTicks({ status, error, className }: { status: string | null | undefined; error?: string | null; className?: string }) {
  const label = labelOf(wa.messageStatus, status);
  const common = cn("inline-flex size-4 shrink-0", className);
  if (status === "sending") {
    return (
      <span className={cn(common, "text-warn")} data-tick="sending" role="img" aria-label={label}>
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
      </span>
    );
  }
  if (status === "failed") {
    const icon = (
      <span className={cn(common, "text-bad")} data-tick="failed" role="img" aria-label={error ? `${label}: ${error}` : label}>
        <AlertCircle className="size-4" aria-hidden />
      </span>
    );
    return error ? (
      <Tooltip>
        <TooltipTrigger asChild>{icon}</TooltipTrigger>
        <TooltipContent>{error}</TooltipContent>
      </Tooltip>
    ) : (
      icon
    );
  }
  if (status === "queued") {
    return (
      <span className={cn(common, "text-warn")} data-tick="queued" role="img" aria-label={label}>
        <Clock3 className="size-4" aria-hidden />
      </span>
    );
  }
  if (status === "sent") {
    return (
      <span className={cn(common, "text-faint")} data-tick="sent" role="img" aria-label={label}>
        <Check className="size-4" aria-hidden />
      </span>
    );
  }
  if (status === "delivered") {
    return (
      <span className={cn(common, "text-faint")} data-tick="delivered" role="img" aria-label={label}>
        <CheckCheck className="size-4" aria-hidden />
      </span>
    );
  }
  if (status === "read" || status === "played") {
    return (
      <span className={cn(common, "text-info")} data-tick="read" role="img" aria-label={label}>
        <CheckCheck className="size-4" aria-hidden />
      </span>
    );
  }
  return null;
}

export function ConversationStateChip({ state, className }: { state: string | null | undefined; className?: string }) {
  if (!state) return null;
  return <StatusChip tone={CONVERSATION_STATE_TONE[state] ?? "neutral"} label={labelOf(wa.conversationState, state)} className={className} />;
}

/** AI intent badge (spark icon: it comes from the model). */
export function IntentChip({ intent, className }: { intent: string | null | undefined; className?: string }) {
  if (!intent) return null;
  return (
    <span data-intent={intent}>
      <StatusChip tone={INTENT_TONE[intent] ?? "neutral"} label={labelOf(wa.intent, intent)} icon={Sparkles} className={className} />
    </span>
  );
}

export function WaStatusDot({ status, showLabel = true, className }: { status: string | null | undefined; showLabel?: boolean; className?: string }) {
  const s = status ?? "disconnected";
  return <StatusDot tone={WA_STATUS_TONE[s] ?? "neutral"} label={labelOf(wa.waStatus, s)} showLabel={showLabel} className={className} />;
}

export function CampaignStatusChip({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return null;
  return <StatusChip tone={CAMPAIGN_STATUS_TONE[status] ?? "neutral"} label={labelOf(wa.campaignStatus, status)} className={className} />;
}

export function RecipientStatusChip({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return null;
  return <StatusChip tone={RECIPIENT_STATUS_TONE[status] ?? "neutral"} label={labelOf(wa.recipientStatus, status)} className={className} />;
}

export function EnrollmentStateChip({ state, className }: { state: string | null | undefined; className?: string }) {
  if (!state) return null;
  return <StatusChip tone={ENROLLMENT_TONE[state] ?? "neutral"} label={labelOf(wa.enrollmentState, state)} className={className} />;
}

/** Pre-flight traffic light: coloured dot + colour name, the reasons in a tooltip (and in the accessible name). */
export function TrafficLight({
  color,
  reasons = [],
  describe = (r) => r.message_ar || r.code,
  showLabel = true,
  className,
}: {
  color: string | null | undefined;
  reasons?: PreflightReason[];
  /** The text of one reason (the campaigns screens pass `reasonText`: hook flags, proofreading suggestions). */
  describe?: (reason: PreflightReason) => string;
  showLabel?: boolean;
  className?: string;
}) {
  if (!color) return <span className="text-faint">—</span>;
  const tone = COLOR_TONE[color] ?? "neutral";
  const text = reasons.map(describe).filter(Boolean);
  const label = labelOf(wa.color, color);
  const dot = (
    <span
      tabIndex={text.length ? 0 : undefined}
      data-color={color}
      aria-label={text.length ? `${label}: ${text.join("، ")}` : label}
      className={cn("inline-flex items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      <StatusDot tone={tone} label={label} showLabel={showLabel} />
    </span>
  );
  if (!text.length) return dot;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{dot}</TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <ul className="list-disc ps-4">
          {text.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

/** Red «يحتاج انتباه» badge: a suspected opt-out waits for the operator (sends to this person are held). */
export function NeedsAttentionBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-sm bg-bad px-1.5 py-0.5 text-meta font-semibold text-white", className)}
      title={wa.attention.hint}
      data-testid="needs-attention"
    >
      <MessageCircleWarning className="size-3.5" aria-hidden />
      {wa.attention.label}
    </span>
  );
}
