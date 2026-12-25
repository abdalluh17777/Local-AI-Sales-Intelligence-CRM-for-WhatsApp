import type { Contact } from "@/features/shared-wa/types";

import type { EmailRecipient } from "./EmailDialog";
import { te } from "./i18n";

/** E-mail addresses of contacts (their `email` channels) plus the company's general address. */
export function emailRecipients(contacts: readonly Contact[], generalEmail?: string | null): EmailRecipient[] {
  const out: EmailRecipient[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    for (const ch of c.channels ?? []) {
      const email = (ch.value_normalized ?? ch.value_raw ?? "").trim();
      if (ch.kind !== "email" || !email || seen.has(email.toLowerCase())) continue;
      seen.add(email.toLowerCase());
      out.push({ email, label: c.role ? `${c.full_name} (${c.role})` : c.full_name, contactId: c.id });
    }
  }
  if (generalEmail && !seen.has(generalEmail.toLowerCase())) out.push({ email: generalEmail, label: te.generalEmail, contactId: null });
  return out;
}
