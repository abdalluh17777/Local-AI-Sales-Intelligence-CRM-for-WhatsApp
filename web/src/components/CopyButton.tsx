import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

/** Copies `value` to the clipboard; the icon turns into a tick for 2 s and a toast confirms. */
export function CopyButton({
  value,
  label,
  copiedLabel,
  size = "sm",
  variant = "outline",
  testId,
}: {
  value: string;
  label: string;
  copiedLabel: string;
  size?: "sm" | "xs";
  variant?: "outline" | "ghost" | "default";
  testId?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        toast.success(copiedLabel);
      })
      .catch(() => undefined);
  };
  return (
    <Button type="button" size={size} variant={variant} onClick={copy} data-testid={testId} data-copied={copied || undefined}>
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copied ? copiedLabel : label}
    </Button>
  );
}
