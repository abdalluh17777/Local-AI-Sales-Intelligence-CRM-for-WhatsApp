import { ChevronDown, Copy, FileText, ImageIcon, Megaphone, Mic, RotateCcw, Sticker, Video } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ti } from "@/features/inbox/i18n";
import { fileName, isOutbound, isSendingPlaceholder, mediaKind, mediaUrl, transcriptOf } from "@/features/inbox/utils";
import { MessageTicks } from "@/features/shared-wa/components/chips";
import type { Message } from "@/features/shared-wa/types";
import { formatDateTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Reaction {
  emoji?: string;
  from_me?: boolean;
}

const KIND_ICON = { image: ImageIcon, video: Video, audio: Mic, document: FileText, sticker: Sticker } as const;
const KIND_LABEL: Record<string, string> = { image: ti.image, video: ti.video, audio: ti.audio, document: ti.document, sticker: ti.sticker };

/** Collapsible transcript of a voice message (`raw_json.transcript`) with a copy button. */
function Transcript({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const copy = () => {
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(ti.transcriptCopied))
      .catch(() => undefined);
  };
  return (
    <div className="flex flex-col gap-1" data-testid="transcript">
      <div className="flex items-center gap-1">
        <Button type="button" size="xs" variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
          <ChevronDown className={open ? "rotate-180 transition-transform" : "transition-transform"} aria-hidden />
          {open ? ti.hideTranscript : ti.showTranscript}
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={copy} aria-label={`${ti.copyTranscript}: ${ti.transcript}`}>
          <Copy aria-hidden />
          {ti.copyTranscript}
        </Button>
      </div>
      {open ? (
        <p id={id} className="rounded-md bg-surface-2/80 px-2 py-1.5 text-sm leading-relaxed whitespace-pre-wrap" dir="auto" aria-label={ti.transcript}>
          {text}
        </p>
      ) : null}
    </div>
  );
}

function Media({ m }: { m: Message }) {
  const kind = mediaKind(m);
  if (!kind) return null;
  const url = mediaUrl(m);
  if (url && kind === "image") {
    return (
      <a href={url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg">
        <img src={url} alt={m.body || ti.image} className="max-h-72 w-full object-cover" loading="lazy" />
      </a>
    );
  }
  if (url && kind === "audio") return <audio controls preload="metadata" src={url} className="w-64 max-w-full" aria-label={ti.audio} data-testid="audio-player" />;
  if (url && kind === "video") return <video controls src={url} className="max-h-72 w-full rounded-lg" aria-label={ti.video} />;
  const Icon = KIND_ICON[kind as keyof typeof KIND_ICON] ?? FileText;
  const name = fileName(m.media_path) ?? KIND_LABEL[kind] ?? ti.document;
  const row = (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2 text-muted-foreground">
        <Icon className="size-5" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-col">
        <bdi className="truncate text-sm font-medium" dir="auto">
          {name}
        </bdi>
        <span className="text-meta text-muted-foreground" title={m.media_mime ?? undefined}>
          {KIND_LABEL[kind] ?? ti.document}
        </span>
      </span>
    </span>
  );
  return url ? (
    <a href={url} download className="flex rounded-lg border bg-card/60 p-2 hover:bg-surface-2" aria-label={`${ti.download} ${name}`}>
      {row}
    </a>
  ) : (
    <div className="flex rounded-lg border bg-card/60 p-2" title={ti.mediaNotDownloadable} data-testid="media-row" data-kind={kind}>
      {row}
    </div>
  );
}

interface MessageBubbleProps {
  m: Message;
  /** The quoted message when it is loaded (`quoted_wa_message_id`). */
  quoted?: Message | null;
  onRetry?: (m: Message) => void;
  retrying?: boolean;
}

/**
 * WhatsApp-style bubble (DESIGN.md 5): outbound on the end side (left), inbound on the start side; max 72 %;
 * time and ticks at the bottom end; quoted message, reactions, media rows, failure reason with retry.
 */
export function MessageBubble({ m, quoted, onRetry, retrying }: MessageBubbleProps) {
  const out = isOutbound(m);
  const reactions = (Array.isArray(m.reactions) ? (m.reactions as Reaction[]) : []).filter((r) => r.emoji);
  const kind = mediaKind(m);
  const hasMedia = Boolean(kind);
  const transcript = kind === "audio" ? transcriptOf(m) : null;
  const sending = out && isSendingPlaceholder(m);
  const caption = m.body && !(hasMedia && fileName(m.media_path) === m.body) && m.body !== transcript ? m.body : null;
  return (
    <div
      className={cn("flex w-full", out ? "justify-end" : "justify-start")}
      data-testid={`msg-${m.id}`}
      data-direction={out ? "out" : "in"}
      data-sending={sending || undefined}
      aria-busy={sending || undefined}
    >
      <div className="flex max-w-[72%] flex-col gap-1">
        <div
          className={cn(
            "flex flex-col gap-1.5 rounded-xl border px-3 py-2 text-body",
            out ? "rounded-ee-sm border-brand/15 bg-brand-soft" : "rounded-es-sm bg-card",
            m.status === "failed" && "border-bad/40",
          )}
        >
          {m.campaign_id ? (
            <span className="inline-flex items-center gap-1 self-start text-meta text-muted-foreground">
              <Megaphone className="size-3.5" aria-hidden />
              {ti.campaign}
            </span>
          ) : null}
          {m.quoted_wa_message_id ? (
            <div className="rounded-md border-s-4 border-brand/50 bg-surface-2/80 px-2 py-1 text-meta text-muted-foreground" data-testid="quoted">
              <span className="sr-only">{ti.quoted}: </span>
              <span className="line-clamp-2" dir="auto">
                {quoted?.body || ti.quotedMissing}
              </span>
            </div>
          ) : null}
          <Media m={m} />
          {transcript ? <Transcript text={transcript} /> : null}
          {kind === "audio" && !transcript && m.transcript_error ? (
            <span className="text-meta text-muted-foreground" data-testid="transcript-error" title={m.transcript_error}>
              {ti.transcriptFailed}
            </span>
          ) : null}
          {caption ? (
            <p className="leading-relaxed break-words whitespace-pre-wrap" dir="auto">
              {caption}
            </p>
          ) : null}
          <div className="flex items-center justify-end gap-1 self-end text-meta text-muted-foreground">
            {sending ? <span data-testid="sending-label">{ti.sendingPlaceholder}</span> : null}
            <time dateTime={m.occurred_at} title={formatDateTime(m.occurred_at)} className="tabular">
              {formatTime(m.occurred_at)}
            </time>
            {out ? <MessageTicks status={sending ? "sending" : m.status} error={m.error} /> : null}
          </div>
        </div>
        {m.status === "failed" ? (
          <div className="flex flex-wrap items-center justify-end gap-2 text-meta text-bad" role="note">
            <span>{m.error ? ti.failedReason(m.error) : ti.failedNoReason}</span>
            {onRetry && m.body && !hasMedia ? (
              <Button size="xs" variant="outline" onClick={() => onRetry(m)} disabled={retrying}>
                <RotateCcw aria-hidden />
                {ti.retry}
              </Button>
            ) : null}
          </div>
        ) : m.unknown_delivery && !sending ? (
          <span className="self-end text-meta text-warn">{ti.unknownDelivery}</span>
        ) : null}
        {reactions.length ? (
          <ul aria-label={ti.reactions} className={cn("-mt-2 flex gap-1", out ? "justify-start ps-2" : "justify-end pe-2")}>
            {reactions.map((r, i) => (
              <li key={i} className="rounded-full border bg-card px-1.5 text-sm leading-6 shadow-pop">
                {r.emoji}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
