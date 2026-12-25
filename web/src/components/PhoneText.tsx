import { Fragment, type ReactNode } from "react";

import { isPhoneLike, splitPhones } from "@/lib/phone";
import { cn } from "@/lib/utils";

/** One phone number as an LTR island with tabular digits (DESIGN.md 1). */
export function Phone({ value, className }: { value: string; className?: string }) {
  return (
    <bdi dir="ltr" className={cn("tabular", className)} data-phone>
      {value}
    </bdi>
  );
}

/** Plain text where every phone number becomes an LTR island (toasts, notifications, chips). */
export function TextWithPhones({ text, className }: { text: string | null | undefined; className?: string }): ReactNode {
  if (!text) return null;
  const parts = splitPhones(text);
  if (parts.length === 1) return className ? <span className={className}>{text}</span> : text;
  const body = parts.map((part, i) =>
    i % 2 === 1 ? <Phone key={i} value={part} /> : part ? <Fragment key={i}>{part}</Fragment> : null,
  );
  return className ? <span className={className}>{body}</span> : <>{body}</>;
}

/** A display name that may be a bare phone number (unknown WhatsApp contact): phones get the LTR island. */
export function NameOrPhone({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  if (isPhoneLike(value)) return <Phone value={value} className={className} />;
  return (
    <span dir="auto" className={className}>
      {value}
    </span>
  );
}
