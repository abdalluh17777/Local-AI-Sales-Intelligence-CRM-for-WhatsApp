import { Mail } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { EmailDialog, type EmailContext } from "./EmailDialog";
import { te } from "./i18n";

/** «بريد» action (company header, contact drawer) opening the e-mail dialog. */
export function EmailButton({ ctx, size = "sm", variant = "outline" }: { ctx: EmailContext; size?: "sm" | "default"; variant?: "outline" | "ghost" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size={size} variant={variant} onClick={() => setOpen(true)} data-testid="email-button">
        <Mail aria-hidden />
        {te.button}
      </Button>
      {open ? <EmailDialog open={open} onOpenChange={setOpen} ctx={ctx} /> : null}
    </>
  );
}
