import { Hash, Link2, Mail, Phone, Smartphone, type LucideIcon } from "lucide-react";

import type { Channel } from "@/features/shared-crm/types";

export const CHANNEL_ICONS: Record<string, LucideIcon> = {
  mobile: Smartphone,
  landline: Phone,
  unified920: Hash,
  email: Mail,
  linkedin: Link2,
};

/** The value to show: E.164 for phones, the normalised/raw value otherwise (always rendered LTR). */
export function channelDisplay(ch: Pick<Channel, "kind" | "value_e164" | "value_raw" | "value_normalized">): string {
  return ch.value_e164 || ch.value_normalized || ch.value_raw;
}

/** Primary channel first, then numbers verified on WhatsApp (mobiles before 920 / landline), then the rest. */
export function sortChannels<T extends Pick<Channel, "is_primary" | "wa_exists" | "kind">>(channels: T[]): T[] {
  const score = (c: T) => (c.is_primary ? 0 : 4) + (c.wa_exists ? 0 : 2) + (c.kind === "mobile" ? 0 : 1);
  return [...channels].sort((a, b) => score(a) - score(b));
}

/** Phone types. Every one of them can be checked on WhatsApp (companies register WhatsApp Business on 920
 * and landline numbers too). */
export const PHONE_KINDS: readonly string[] = ["mobile", "landline", "unified920"];

export function isPhoneKind(kind: string | null | undefined): boolean {
  return PHONE_KINDS.includes(kind ?? "");
}

/** Mirror of the API rule (app/services/wa_eligibility.py): a mobile is usable for WhatsApp unless a check said
 * no; a 920 / landline number only after a check said yes. */
export function waUsable(ch: Pick<Channel, "kind" | "wa_exists">): boolean {
  if (ch.kind === "mobile") return ch.wa_exists !== false;
  return isPhoneKind(ch.kind) && ch.wa_exists === true;
}
