import { FlaskConical, Plus, Smartphone } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/features/auth/api";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { useCreateAccount, useWaConnectionLive } from "@/features/settings/whatsapp/api";
import { AccountCard } from "@/features/settings/whatsapp/components/AccountCard";
import { tw } from "@/features/settings/whatsapp/i18n";
import { useGatewayFake, useWaAccounts } from "@/features/shared-wa/api";
import { Field } from "@/features/shared-wa/components/form";
import { errorMessage } from "@/lib/api/client";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";

function AddAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [label, setLabel] = useState("");
  const create = useCreateAccount();
  const submit = () =>
    create.mutate(
      { label: label.trim() },
      {
        onSuccess: (acc) => {
          if (acc.warnings?.includes("gateway_unavailable")) toast.warning(tw.gatewayDownOnCreate);
          else toast.success(tw.created);
          setLabel("");
          onOpenChange(false);
        },
      },
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tw.addTitle}</DialogTitle>
          <DialogDescription>{tw.addDescription}</DialogDescription>
        </DialogHeader>
        <form
          id="wa-add-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label={tw.label} hint={tw.labelHint} required error={create.isError ? errorMessage(create.error) : undefined}>
            {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} autoFocus />}
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {ar.common.cancel}
          </Button>
          <Button type="submit" form="wa-add-form" disabled={!label.trim() || create.isPending}>
            {create.isPending ? ar.common.saving : tw.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** الإعدادات › واتساب: accounts, QR / pairing-code link flow, disconnect, logout, edit, delete (DESIGN.md 4.12). */
export default function WhatsappSettingsPage() {
  const accounts = useWaAccounts();
  const fake = useGatewayFake();
  const isAdmin = useCurrentUser()?.role === "admin";
  const [adding, setAdding] = useState(false);
  const showSkeleton = useDelayedFlag(accounts.isPending);
  useWaConnectionLive();

  return (
    <div className="flex flex-col gap-4" data-testid="settings-whatsapp">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-section font-semibold">{tw.title}</h2>
          <p className="text-sm text-muted-foreground">{tw.description}</p>
        </div>
        {isAdmin ? (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            {tw.add}
          </Button>
        ) : null}
      </div>

      {fake ? (
        <div role="status" data-testid="fake-banner" className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn-soft px-3 py-2 text-sm">
          <FlaskConical className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <span>{tw.fakeBanner}</span>
        </div>
      ) : null}
      {!isAdmin ? <AdminNotice /> : null}

      {accounts.isPending ? (
        showSkeleton ? (
          <div className="grid gap-4 xl:grid-cols-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-48 rounded-xl" />
            ))}
          </div>
        ) : null
      ) : accounts.isError ? (
        <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : accounts.data.length === 0 ? (
        <EmptyState
          icon={Smartphone}
          title={tw.empty}
          description={tw.emptyHint}
          action={
            isAdmin ? (
              <Button onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                {tw.add}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {accounts.data.map((a) => (
            <AccountCard key={a.id} account={a} isAdmin={isAdmin} />
          ))}
        </div>
      )}

      <AddAccountDialog open={adding} onOpenChange={setAdding} />
    </div>
  );
}
