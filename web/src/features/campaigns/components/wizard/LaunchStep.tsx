import { Rocket, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { useLaunchCampaign } from "@/features/campaigns/api";
import { InlineError, Notice, Stat } from "@/features/campaigns/components/bits";
import { StepFrame } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { count, planOf } from "@/features/campaigns/model";
import { useWaAccounts } from "@/features/shared-wa/api";
import { WaStatusDot } from "@/features/shared-wa/components/chips";
import { InfoRow, Panel } from "@/features/shared-wa/components/form";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { Campaign } from "@/features/shared-wa/types";
import { formatDateTime, formatNumber } from "@/lib/format";

const l = ct.launch;

/** Step 6: summary and «إطلاق الحملة» (ConfirmDialog → POST /launch → monitor). */
export function LaunchStep({ campaign, onBack, onReview }: { campaign: Campaign; onBack: () => void; onReview: () => void }) {
  const navigate = useNavigate();
  const accounts = useWaAccounts();
  const launch = useLaunchCampaign(campaign.id);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const counts = campaign.counts;
  const approved = count(counts, "approved");
  const pending = count(counts, "pending");
  const plan = planOf(campaign);
  const all = accounts.data ?? [];
  const chosen = campaign.wa_account_ids.length
    ? campaign.wa_account_ids.map((id) => all.find((a) => a.id === id) ?? { id, label: id, status: "disconnected" })
    : all.filter((a) => a.is_default);
  const anyConnected = chosen.some((a) => a.status === "connected");

  return (
    <StepFrame
      n={6}
      title={l.title}
      description={l.description}
      testId="step-launch"
      onBack={onBack}
      next={
        <Button type="button" onClick={() => setConfirm(true)} disabled={launch.isPending} data-testid="launch-button">
          <Rocket aria-hidden />
          {l.launch}
        </Button>
      }
    >
      <Panel title={l.recipients} testId="launch-summary">
        <div className="grid grid-cols-3 gap-3">
          <Stat label={l.approved} value={formatNumber(approved)} testId="launch-approved" />
          <Stat label={l.pending} value={formatNumber(pending)} testId="launch-pending" />
          <Stat label={l.excluded} value={formatNumber(count(counts, "excluded"))} testId="launch-excluded" />
        </div>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <InfoRow label={l.template}>
            <span dir="auto">{campaign.template_name ?? "—"}</span>
          </InfoRow>
          <InfoRow label={l.personalization}>{labelOf(wa.personalization, campaign.personalization_mode)}</InfoRow>
          <InfoRow label={l.approval}>{labelOf(wa.approval, campaign.approval_mode)}</InfoRow>
          <InfoRow label={l.window}>
            <span className="tabular">
              {formatDateTime(campaign.window_start)} — {formatDateTime(campaign.window_end)}
            </span>
          </InfoRow>
          <InfoRow label={l.firstSend}>
            <span className="tabular">{formatDateTime(plan?.first_send_at)}</span>
          </InfoRow>
          <InfoRow label={l.lastSend}>
            <span className="tabular">{formatDateTime(plan?.last_send_at)}</span>
          </InfoRow>
          <InfoRow label={l.accounts} className="sm:col-span-2">
            {chosen.length ? (
              <ul className="flex flex-wrap gap-3">
                {chosen.map((a) => (
                  <li key={a.id} className="inline-flex items-center gap-2">
                    <Ltr>{a.label}</Ltr>
                    <WaStatusDot status={a.status} />
                  </li>
                ))}
              </ul>
            ) : (
              l.defaultAccount
            )}
          </InfoRow>
        </dl>
      </Panel>

      {pending > 0 ? (
        <Notice
          tone="warn"
          icon={<TriangleAlert className="size-5 text-warn" aria-hidden />}
          title={l.pendingWarn(pending)}
          actions={
            <Button type="button" size="sm" variant="outline" onClick={onReview}>
              {l.goReview}
            </Button>
          }
        />
      ) : null}
      {approved === 0 ? <Notice tone="warn" icon={<TriangleAlert className="size-5 text-warn" aria-hidden />} title={l.noApproved} /> : null}
      {accounts.data && chosen.length && !anyConnected ? (
        <Notice tone="bad" icon={<TriangleAlert className="size-5 text-bad" aria-hidden />} title={l.noConnected} />
      ) : null}
      <InlineError error={error} testId="launch-error" />

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={l.confirmTitle}
        description={l.confirmBody(approved)}
        confirmLabel={l.confirm}
        onConfirm={async () => {
          setError(null);
          try {
            await launch.mutateAsync();
            toast.success(l.launched);
            void navigate(`/campaigns/${campaign.id}`);
          } catch (err) {
            setError(err);
          }
        }}
      />
    </StepFrame>
  );
}
