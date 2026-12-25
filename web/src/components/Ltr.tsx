import type { ReactNode } from "react";

/** LTR island for phone numbers, e-mails, URLs, placeholders and IDs inside RTL text (DESIGN.md 1). */
export function Ltr({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <bdi dir="ltr" className={className}>
      {children}
    </bdi>
  );
}
