import { CircleCheck, Loader2, RefreshCw, Smartphone, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { WaStatusDot } from "@/features/shared-wa/components/chips";
import type { WaAccount } from "@/features/shared-wa/types";
import { useAccountStatusPoll, useQr } from "@/features/settings/whatsapp/api";
import { tw } from "@/features/settings/whatsapp/i18n";
import { errorMessage } from "@/lib/api/client";
import { useNow } from "@/lib/hooks";

interface QrDialogProps {
  account: WaAccount;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** POST /connect again (new QR). */
  onRenew: () => void;
  renewing: boolean;
  /** Error of the last POST /connect. */
  error?: unknown;
}

/**
 * QR link flow: the image comes from GET /qr and is replaced live by `wa.connection` events (qr, qr_expires_at);
 * a countdown shows the remaining validity; the dialog turns into a success state when the account is connected.
 */
export function QrDialog({ account, open, onOpenChange, onRenew, renewing, error }: QrDialogProps) {
  const connected = account.status === "connected";
  const qr = useQr(account.id, open && !connected);
  useAccountStatusPoll(account.id, open && !connected);
  const now = useNow(1000);
  const [hadQr, setHadQr] = useState(false);
  const image = qr.data?.qr ?? null;
  if (image && !hadQr) setHadQr(true);
  const expiresAt = qr.data?.expires_at ? new Date(qr.data.expires_at).getTime() : null;
  const secondsLeft = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : null;
  // Scanned: the gateway drops the QR and reports "connecting" until the session opens.
  const scanned = hadQr && account.status === "connecting";
  const expired = !scanned && ((secondsLeft !== null && secondsLeft <= 0) || (hadQr && !image && !renewing));
  // The gateway closes an unscanned socket (qr_timeout) or the phone removed the device: offer a new QR.
  const failed = Boolean(error) || account.status === "logged_out" || (hadQr && account.status === "disconnected" && !renewing);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="qr-dialog">
        <DialogHeader>
          <DialogTitle>{tw.qrTitle(account.label)}</DialogTitle>
          <DialogDescription>{tw.qrDescription}</DialogDescription>
        </DialogHeader>

        {connected ? (
          <div role="status" className="flex flex-col items-center gap-3 py-6 text-center" data-testid="qr-success">
            <span className="flex size-14 items-center justify-center rounded-full bg-ok-soft text-ok">
              <CircleCheck className="size-8" aria-hidden />
            </span>
            <p className="text-title font-semibold">{tw.success}</p>
            <p className="text-sm text-muted-foreground">{tw.successBody(account.phone_e164 ?? "")}</p>
            {account.phone_e164 ? (
              <Ltr className="text-body font-semibold tabular">{account.phone_e164}</Ltr>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
            <ol className="flex flex-1 flex-col gap-3 text-sm" aria-label={tw.qrDescription}>
              {tw.qrSteps.map((step, i) => (
                <li key={step} className="flex items-start gap-2">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-meta font-semibold text-brand tabular">
                    {i + 1}
                  </span>
                  <span className="pt-0.5">{step}</span>
                </li>
              ))}
              <li className="mt-2 flex items-center gap-2 text-muted-foreground">
                <WaStatusDot status={account.status} />
                {account.status === "connecting" ? <span>{tw.connecting}</span> : null}
              </li>
            </ol>

            <div className="flex shrink-0 flex-col items-center gap-2">
              <div className="relative flex size-64 items-center justify-center rounded-xl border bg-white p-3">
                {scanned ? (
                  <div className="flex flex-col items-center gap-2 text-center text-sm text-neutral-700" role="status">
                    <Loader2 className="size-6 animate-spin motion-reduce:animate-none" aria-hidden />
                    {tw.connecting}
                  </div>
                ) : image && !expired && !failed ? (
                  <img src={image} alt={tw.qrAlt} className="size-full object-contain [image-rendering:pixelated]" data-testid="qr-image" />
                ) : expired ? (
                  <div className="flex flex-col items-center gap-2 text-center text-sm text-neutral-700">
                    <TriangleAlert className="size-6 text-warn" aria-hidden />
                    {tw.qrExpired}
                  </div>
                ) : failed ? (
                  <div className="flex flex-col items-center gap-2 text-center text-sm text-neutral-700">
                    <Smartphone className="size-6" aria-hidden />
                    {tw.failed}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 text-sm text-neutral-700" role="status">
                    <Skeleton className="size-40 bg-neutral-200" />
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                      {tw.qrWaiting}
                    </span>
                  </div>
                )}
              </div>
              {secondsLeft !== null && !expired ? (
                <p className="text-meta text-muted-foreground tabular" data-testid="qr-countdown">
                  {tw.qrExpiresIn(secondsLeft)}
                </p>
              ) : (
                <p className="text-meta text-muted-foreground">{tw.qrRefreshing}</p>
              )}
              {error ? <p className="max-w-64 text-center text-meta text-bad">{errorMessage(error)}</p> : null}
              {expired || failed ? (
                <Button size="sm" variant="outline" onClick={onRenew} disabled={renewing}>
                  <RefreshCw aria-hidden />
                  {tw.qrRenew}
                </Button>
              ) : null}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant={connected ? "default" : "outline"} onClick={() => onOpenChange(false)}>
            {tw.done}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
