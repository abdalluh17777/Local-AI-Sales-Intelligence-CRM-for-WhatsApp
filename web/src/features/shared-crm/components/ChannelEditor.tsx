// Channel list + editor for one contact: kind chip, E.164 value (LTR), primary toggle, WhatsApp status badge,
// "تحقق على واتساب" (every phone type: 920 and landline numbers can carry WhatsApp Business too), delete, and an add row that shows the
// normalised result returned by the API.

import { CircleCheck, CircleHelp, CircleX, LoaderCircle, Phone, Plus, ShieldCheck, Star, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAddChannel, useDeleteChannel, useUpdateChannel, useVerifyChannel } from "@/features/contacts/api";
import { isUnavailable } from "@/features/shared-crm/api";
import { CHANNEL_ICONS, channelDisplay, isPhoneKind } from "@/features/shared-crm/channels";
import { RelativeTime, SimpleSelect } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Channel, ChannelKind, CheckResult, Contact } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const KINDS: ChannelKind[] = ["mobile", "landline", "unified920", "email", "linkedin"];

/** Kind icon + Arabic label in a neutral chip. */
export function ChannelKindChip({ kind, className }: { kind: string; className?: string }) {
  const Icon = CHANNEL_ICONS[kind] ?? Phone;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta text-muted-foreground",
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {crm.channelKind[kind] ?? kind}
    </span>
  );
}

/** WhatsApp status of a phone channel as a status chip (icon + label + colour). */
export function WaBadge({ channel }: { channel: Pick<Channel, "wa_exists" | "wa_business_name" | "wa_checked_at"> }) {
  if (channel.wa_exists === true)
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        <StatusChip tone="ok" icon={CircleCheck} label={crm.channels.onWhatsapp} />
        {channel.wa_business_name ? (
          <span className="text-meta text-muted-foreground" dir="auto">
            {channel.wa_business_name}
          </span>
        ) : null}
      </span>
    );
  if (channel.wa_exists === false) return <StatusChip tone="bad" icon={CircleX} label={crm.channels.notOnWhatsapp} />;
  return <StatusChip tone="neutral" icon={CircleHelp} label={crm.channels.notChecked} />;
}

type VerifyState =
  | { status: "checking" }
  | { status: "unavailable" }
  | { status: "error"; message: string }
  | { status: "done"; result: CheckResult };

function ChannelRow({ contact, channel, readOnly }: { contact: Contact; channel: Channel; readOnly?: boolean }) {
  const verify = useVerifyChannel();
  const update = useUpdateChannel();
  const del = useDeleteChannel();
  const [state, setState] = useState<VerifyState | null>(null);
  const [confirm, setConfirm] = useState(false);
  const isPhone = isPhoneKind(channel.kind);

  function runVerify() {
    setState({ status: "checking" });
    verify.mutate(
      { contactId: contact.id, channelId: channel.id },
      {
        onSuccess: (result) => setState({ status: "done", result }),
        onError: (err) =>
          setState(isUnavailable(err) ? { status: "unavailable" } : { status: "error", message: errorMessage(err) }),
      },
    );
  }

  const shown =
    state?.status === "done"
      ? {
          wa_exists: state.result.exists ?? null,
          wa_business_name: state.result.business_name ?? null,
          wa_checked_at: null,
        }
      : channel;
  // a 920 / landline number is used for WhatsApp only once a check confirmed it (app/services/wa_eligibility.py)
  const confirmFirst = isPhone && channel.kind !== "mobile" && shown.wa_exists == null;

  return (
    <li className="flex flex-wrap items-center gap-2 py-2" data-testid={`channel-${channel.id}`}>
      <ChannelKindChip kind={channel.kind} />
      <span className="min-w-0 font-medium">
        {channel.kind === "linkedin" || channel.kind === "email" ? (
          <a
            href={channel.kind === "email" ? `mailto:${channel.value_raw}` : channel.value_raw}
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            <Ltr>{channelDisplay(channel)}</Ltr>
          </a>
        ) : isPhone ? (
          <a href={`tel:${channelDisplay(channel)}`} className="hover:underline">
            <Ltr className="tabular">{channelDisplay(channel)}</Ltr>
          </a>
        ) : (
          <Ltr>{channelDisplay(channel)}</Ltr>
        )}
      </span>
      {channel.is_primary ? (
        <span className="inline-flex items-center gap-1 rounded-sm bg-brand-soft px-1.5 py-0.5 text-meta text-brand">
          <Star className="size-3" aria-hidden />
          {crm.channels.primary}
        </span>
      ) : null}
      {isPhone ? (
        state?.status === "unavailable" ? (
          <StatusChip tone="warn" icon={CircleHelp} label={crm.common.gatewayUnavailable} />
        ) : state?.status === "error" ? (
          <StatusChip tone="bad" icon={CircleX} label={`${crm.channels.verifyError}: ${state.message}`} />
        ) : (
          <WaBadge channel={shown} />
        )
      ) : null}
      {confirmFirst ? <span className="text-meta text-muted-foreground">{crm.channels.waAfterCheck}</span> : null}
      {isPhone && channel.wa_checked_at && state?.status !== "done" ? (
        <span className="text-meta text-muted-foreground">
          <RelativeTime value={channel.wa_checked_at} />
        </span>
      ) : null}
      {!readOnly ? (
        <span className="ms-auto flex items-center gap-1">
          {isPhone ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={runVerify}
              disabled={state?.status === "checking"}
            >
              {state?.status === "checking" ? (
                <LoaderCircle className="animate-spin" aria-hidden />
              ) : (
                <ShieldCheck aria-hidden />
              )}
              {state?.status === "checking" ? crm.channels.verifying : crm.channels.verify}
            </Button>
          ) : null}
          {!channel.is_primary ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={crm.channels.makePrimary}
                  onClick={() => update.mutate({ contactId: contact.id, channelId: channel.id, is_primary: true })}
                >
                  <Star aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{crm.channels.makePrimary}</TooltipContent>
            </Tooltip>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={crm.channels.remove}
            onClick={() => setConfirm(true)}
          >
            <Trash2 aria-hidden />
          </Button>
        </span>
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={crm.channels.remove}
        description={crm.channels.removeQuestion}
        variant="danger"
        confirmLabel={crm.common.delete}
        onConfirm={() => del.mutateAsync({ contactId: contact.id, channelId: channel.id })}
      />
    </li>
  );
}

/** Channels of one contact plus the add row (raw value → normalised E.164 and kind chip). */
export function ChannelEditor({ contact, readOnly }: { contact: Contact; readOnly?: boolean }) {
  const add = useAddChannel();
  const [raw, setRaw] = useState("");
  const [kind, setKind] = useState<ChannelKind | null>(null);
  const [added, setAdded] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const channels = contact.channels ?? [];

  function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!raw.trim()) return;
    setError(null);
    const before = new Set(channels.map((c) => c.id));
    add.mutate(
      { contactId: contact.id, value_raw: raw.trim(), kind, is_primary: channels.length === 0 ? true : null },
      {
        onSuccess: (updated) => {
          const fresh = (updated?.channels ?? []).find((c) => !before.has(c.id)) ?? null;
          setAdded(fresh);
          setRaw("");
          setKind(null);
          toast.success(crm.channels.added);
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {channels.length ? (
        <ul className="divide-y">
          {channels.map((ch) => (
            <ChannelRow key={ch.id} contact={contact} channel={ch} readOnly={readOnly} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{crm.channels.empty}</p>
      )}
      {!readOnly ? (
        <form
          onSubmit={submit}
          className="flex flex-col gap-2 rounded-lg border border-dashed p-2"
          aria-label={crm.channels.add}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              placeholder={crm.channels.valuePlaceholder}
              aria-label={crm.channels.value}
              className="min-w-48 flex-1 bidi-auto"
            />
            <SimpleSelect
              className="w-40"
              size="default"
              label={crm.channels.kind}
              value={kind}
              onChange={(v) => setKind(v as ChannelKind | null)}
              noneLabel={crm.channels.autoKind}
              options={KINDS.map((k) => ({ value: k, label: crm.channelKind[k] ?? k }))}
            />
            <Button type="submit" variant="secondary" disabled={!raw.trim() || add.isPending}>
              <Plus aria-hidden />
              {crm.channels.add}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-meta text-bad">
              {error}
            </p>
          ) : null}
          {added ? (
            <p
              className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground"
              role="status"
              data-testid="channel-normalised"
            >
              {crm.channels.normalised}:
              <Ltr className="font-semibold text-foreground tabular">{channelDisplay(added)}</Ltr>
              <ChannelKindChip kind={added.kind} />
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
