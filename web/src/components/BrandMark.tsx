import { cn } from "@/lib/utils";

/** App mark: a message with a check, on the brand accent. Decorative; the product name is always next to it. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("shrink-0", className)}>
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <path
        d="M10.5 7.5h11a4 4 0 0 1 4 4v6.6a4 4 0 0 1-4 4h-5.3l-4.6 3.9a.7.7 0 0 1-1.1-.6v-3.3a4 4 0 0 1-4-4v-6.6a4 4 0 0 1 4-4z"
        fill="var(--accent-ink)"
      />
      <path
        d="M11.9 14.9l2.9 2.9 5.4-5.7"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
