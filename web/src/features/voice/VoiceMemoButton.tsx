import { Mic } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { tv } from "./i18n";
import { VoiceMemoDialog, type VoiceMemoTarget } from "./VoiceMemoDialog";

/** «ملاحظة صوتية» button + dialog (company timeline tab, task drawer). */
export function VoiceMemoButton({ target, size = "sm", variant = "outline" }: { target: VoiceMemoTarget; size?: "sm" | "default"; variant?: "outline" | "ghost" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size={size} variant={variant} onClick={() => setOpen(true)} data-testid="voice-memo-button">
        <Mic aria-hidden />
        {tv.button}
      </Button>
      {open ? <VoiceMemoDialog open={open} onOpenChange={setOpen} target={target} /> : null}
    </>
  );
}
