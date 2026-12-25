import { CircleCheck, Copy, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/features/shared-wa/components/form";
import type { WaAccount } from "@/features/shared-wa/types";
import { useAccountStatusPoll, usePair } from "@/features/settings/whatsapp/api";
import { tw } from "@/features/settings/whatsapp/i18n";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

interface PairDialogProps {
  account: WaAccount;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Pairing-code link: phone → POST /pair → an 8-character code (ABCD-EFGH) typed on the phone. */
export function PairDialog({ account, open, onOpenChange }: PairDialogProps) {
  const [phone, setPhone] = useState(account.phone_e164 ?? "");
  const pair = usePair();
  const code = pair.data?.code ?? null;
  const connected = account.status === "connected";
  useAccountStatusPoll(account.id, open && Boolean(code) && !connected);

  const request = () => pair.mutate({ id: account.id, phone: phone.trim() });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) pair.reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="pair-dialog">
        <DialogHeader>
          <DialogTitle>{tw.pairTitle(account.label)}</DialogTitle>
          <DialogDescription>{tw.pairDescription}</DialogDescription>
        </DialogHeader>

        {connected ? (
          <div role="status" className="flex flex-col items-center gap-2 py-4 text-center">
            <CircleCheck className="size-8 text-ok" aria-hidden />
            <p className="font-semibold">{tw.success}</p>
          </div>
        ) : code ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col items-center gap-2 rounded-xl border bg-surface-2 p-4">
              <span className="text-meta text-muted-foreground">{tw.pairCode}</span>
              <Ltr className="font-mono text-[32px] font-semibold tracking-widest tabular" >
                <span data-testid="pair-code">{code}</span>
              </Ltr>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard?.writeText(code).then(
                    () => toast.success(tw.copied),
                    () => undefined,
                  );
                }}
              >
                <Copy aria-hidden />
                {tw.copy}
              </Button>
            </div>
            <ol className="flex list-decimal flex-col gap-1 ps-5 text-sm">
              {tw.pairSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              {tw.pairWaiting}
            </p>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              request();
            }}
          >
            <Field label={tw.pairPhone} hint={tw.pairPhoneHint} error={pair.isError ? errorMessage(pair.error) : undefined}>
              {(id) => (
                <Input
                  id={id}
                  dir="ltr"
                  inputMode="tel"
                  autoComplete="off"
                  className="text-end"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="05XXXXXXXX"
                />
              )}
            </Field>
            <Button type="submit" disabled={!phone.trim() || pair.isPending} className="self-start">
              {pair.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {tw.pairRequest}
            </Button>
          </form>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {connected ? tw.done : ar.common.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
