import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Drawer } from "@/features/shared-wa/components/Drawer";
import { Field } from "@/features/shared-wa/components/form";
import type { WaAccount } from "@/features/shared-wa/types";
import { usePatchAccount } from "@/features/settings/whatsapp/api";
import { tw } from "@/features/settings/whatsapp/i18n";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

/** Edit label, daily cap (empty = warm-up), warm-up start and default flag (PATCH, admin). */
export function AccountDrawer({ account, open, onOpenChange }: { account: WaAccount; open: boolean; onOpenChange: (o: boolean) => void }) {
  const patch = usePatchAccount(account.id);
  const [label, setLabel] = useState(account.label);
  const [cap, setCap] = useState(account.daily_cap === null ? "" : String(account.daily_cap));
  const [warmup, setWarmup] = useState(account.warmup_started_on ?? "");
  const [isDefault, setIsDefault] = useState(account.is_default);
  const capNumber = cap.trim() === "" ? null : Number(cap);
  const capInvalid = capNumber !== null && (!Number.isInteger(capNumber) || capNumber < 1 || capNumber > 1000);

  const save = () =>
    patch.mutate(
      { label: label.trim(), daily_cap: capNumber, warmup_started_on: warmup || null, is_default: isDefault },
      {
        onSuccess: () => {
          toast.success(tw.saved);
          onOpenChange(false);
        },
      },
    );

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={tw.editTitle(account.label)}
      testId="account-drawer"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {ar.common.cancel}
          </Button>
          <Button onClick={save} disabled={patch.isPending || !label.trim() || capInvalid}>
            {patch.isPending ? ar.common.saving : ar.common.save}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={tw.label} hint={tw.labelHint} required>
          {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} />}
        </Field>
        <Field label={tw.dailyCapField} hint={tw.dailyCapFieldHint} error={capInvalid ? ar.validation.number : undefined}>
          {(id) => (
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              dir="ltr"
              className="w-32 text-end tabular"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
              placeholder={tw.dailyCapWarmup}
            />
          )}
        </Field>
        <Field label={tw.warmupField}>
          {(id) => <Input id={id} type="date" dir="ltr" className="w-48 text-end" value={warmup} onChange={(e) => setWarmup(e.target.value)} />}
        </Field>
        <label className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          {tw.defaultField}
          <Switch checked={isDefault} onCheckedChange={setIsDefault} aria-label={tw.defaultField} />
        </label>
        {patch.isError ? (
          <p role="alert" className="text-sm text-bad">
            {errorMessage(patch.error)}
          </p>
        ) : null}
      </div>
    </Drawer>
  );
}
