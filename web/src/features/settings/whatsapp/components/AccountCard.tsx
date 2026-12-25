import { KeyRound, LogOut, MoreHorizontal, Pencil, PlugZap, QrCode, Trash2, Unplug } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WaStatusDot } from "@/features/shared-wa/components/chips";
import { RelativeTime } from "@/features/shared-wa/components/form";
import type { WaAccount } from "@/features/shared-wa/types";
import { useConnect, useDeleteAccount, useDisconnect, useLogout } from "@/features/settings/whatsapp/api";
import { AccountDrawer } from "@/features/settings/whatsapp/components/AccountDrawer";
import { PairDialog } from "@/features/settings/whatsapp/components/PairDialog";
import { QrDialog } from "@/features/settings/whatsapp/components/QrDialog";
import { tw } from "@/features/settings/whatsapp/i18n";
import { formatDate, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

const LINKED = new Set(["connected", "connecting", "qr"]);

export function AccountCard({ account, isAdmin }: { account: WaAccount; isAdmin: boolean }) {
  const [qrOpen, setQrOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [confirm, setConfirm] = useState<"logout" | "delete" | null>(null);
  const connect = useConnect();
  const disconnect = useDisconnect();
  const logout = useLogout();
  const remove = useDeleteAccount();
  const connected = account.status === "connected";
  const deletable = account.status === "disconnected" || account.status === "logged_out";
  const capUsed = account.cap_today > 0 ? Math.min(1, account.sends_today / account.cap_today) : 0;

  const startQr = () => {
    connect.reset();
    connect.mutate(account.id);
    setQrOpen(true);
  };

  return (
    <article
      aria-labelledby={`wa-${account.id}-title`}
      data-testid={`wa-account-${account.id}`}
      data-status={account.status}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`wa-${account.id}-title`} className="text-title font-semibold" dir="auto">
              {account.label}
            </h3>
            {account.is_default ? <span className="rounded-sm bg-brand-soft px-2 py-0.5 text-meta font-medium text-brand">{tw.default}</span> : null}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {account.phone_e164 ? <Ltr className="tabular">{account.phone_e164}</Ltr> : tw.noPhone}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <WaStatusDot status={account.status} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={tw.actions(account.label)}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {isAdmin ? (
                <DropdownMenuItem onSelect={() => setEditOpen(true)}>
                  <Pencil aria-hidden />
                  {tw.edit}
                </DropdownMenuItem>
              ) : null}
              {/* Disconnect and logout are admin-only in the API (403 for operators, ). */}
              {isAdmin && LINKED.has(account.status) ? (
                <DropdownMenuItem onSelect={() => disconnect.mutate(account.id, { onSuccess: () => toast.success(tw.disconnected) })}>
                  <Unplug aria-hidden />
                  {tw.disconnect}
                </DropdownMenuItem>
              ) : null}
              {isAdmin && account.status !== "logged_out" ? (
                <DropdownMenuItem onSelect={() => setConfirm("logout")}>
                  <LogOut aria-hidden />
                  {tw.logout}
                </DropdownMenuItem>
              ) : null}
              {!isAdmin ? (
                <DropdownMenuItem disabled data-testid="wa-admin-only">
                  {tw.adminOnlyActions}
                </DropdownMenuItem>
              ) : null}
              {isAdmin ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" disabled={!deletable} onSelect={() => setConfirm("delete")}>
                    <Trash2 aria-hidden />
                    {deletable ? tw.delete : tw.deleteDisabled}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-meta text-muted-foreground">{tw.dailyCap}</dt>
          <dd className="tabular">{account.daily_cap === null ? tw.dailyCapWarmup : formatNumber(account.daily_cap)}</dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">{tw.sendsToday}</dt>
          <dd className="tabular" dir="ltr">
            {`${formatNumber(account.sends_today)} / ${formatNumber(account.cap_today)}`}
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">{tw.warmupStart}</dt>
          <dd className="tabular">{formatDate(account.warmup_started_on)}</dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">{tw.lastConnected}</dt>
          <dd>
            <RelativeTime value={account.last_connected_at} />
          </dd>
        </div>
      </dl>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <div className={cn("h-full rounded-full", capUsed >= 1 ? "bg-warn" : "bg-ok")} style={{ width: `${capUsed * 100}%` }} />
      </div>

      {!connected ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={startQr} disabled={connect.isPending}>
            <QrCode aria-hidden />
            {tw.connectQr}
          </Button>
          <Button variant="outline" onClick={() => setPairOpen(true)}>
            <KeyRound aria-hidden />
            {tw.connectCode}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-ok">
          <PlugZap className="size-4" aria-hidden />
          <span>{tw.ready}</span>
        </div>
      )}

      {qrOpen ? (
        <QrDialog
          account={account}
          open={qrOpen}
          onOpenChange={setQrOpen}
          onRenew={() => connect.mutate(account.id)}
          renewing={connect.isPending}
          error={connect.error}
        />
      ) : null}
      {pairOpen ? <PairDialog account={account} open={pairOpen} onOpenChange={setPairOpen} /> : null}
      {editOpen ? <AccountDrawer account={account} open={editOpen} onOpenChange={setEditOpen} /> : null}
      <ConfirmDialog
        open={confirm === "logout"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={tw.logoutTitle(account.label)}
        description={tw.logoutBody}
        confirmLabel={tw.logout}
        variant="danger"
        onConfirm={() => logout.mutateAsync(account.id).then(() => toast.success(tw.loggedOut))}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={tw.deleteTitle(account.label)}
        description={tw.deleteBody}
        confirmLabel={tw.delete}
        variant="danger"
        onConfirm={() => remove.mutateAsync(account.id).then(() => toast.success(tw.deleted))}
      />
    </article>
  );
}
