import { ArrowRight, Megaphone } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCampaign, useCampaignLive } from "@/features/campaigns/api";
import { AudienceStep } from "@/features/campaigns/components/wizard/AudienceStep";
import { LaunchStep } from "@/features/campaigns/components/wizard/LaunchStep";
import { PersonalizeStep } from "@/features/campaigns/components/wizard/PersonalizeStep";
import { ReviewStep } from "@/features/campaigns/components/wizard/ReviewStep";
import { ScheduleStep } from "@/features/campaigns/components/wizard/ScheduleStep";
import { TemplateStep } from "@/features/campaigns/components/wizard/TemplateStep";
import { StepRail } from "@/features/campaigns/components/wizard/WizardFrame";
import { ct } from "@/features/campaigns/i18n";
import { clampStep, EDITABLE_STATUSES, parseIds, wizardSteps } from "@/features/campaigns/model";
import { CampaignStatusChip } from "@/features/shared-wa/components/chips";
import { isApiError } from "@/lib/api/client";
import { useDelayedFlag } from "@/lib/hooks";

const w = ct.wizard;

/**
 * /campaigns/new (optionally `?company_ids=a,b,c`) and /campaigns/:id/wizard?step=N. The draft is created when the
 * audience is first resolved; from then on the URL carries the id and the step, so a reload resumes.
 */
export default function CampaignWizardPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const campaign = useCampaign(id);
  useCampaignLive(id);
  const showSkeleton = useDelayedFlag(Boolean(id) && campaign.isPending);
  const c = campaign.data;

  const backLink = (
    <Button asChild variant="outline">
      <Link to="/campaigns">
        <ArrowRight aria-hidden />
        {w.backToList}
      </Link>
    </Button>
  );
  const header = (
    <PageHeader
      title={c ? w.editTitle(c.name) : w.newTitle}
      description={c ? <CampaignStatusChip status={c.status} /> : w.description}
      actions={backLink}
    />
  );

  if (id && campaign.isPending) {
    return (
      <div>
        {header}
        {showSkeleton ? <Skeleton className="h-96 w-full" /> : null}
      </div>
    );
  }
  if (id && campaign.isError) {
    return (
      <div>
        {header}
        {isApiError(campaign.error) && campaign.error.status === 404 ? (
          <EmptyState icon={Megaphone} title={w.notFound} action={backLink} />
        ) : (
          <ErrorState error={campaign.error} onRetry={() => void campaign.refetch()} />
        )}
      </div>
    );
  }
  if (c && !EDITABLE_STATUSES.includes(c.status)) {
    return (
      <div>
        {header}
        <EmptyState
          icon={Megaphone}
          title={w.launchedNotice}
          action={
            <Button asChild>
              <Link to={`/campaigns/${c.id}`}>{w.openMonitor}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const requested = Number(params.get("step")) || 1;
  const steps = wizardSteps(c, requested);
  const step = c ? clampStep(params.get("step"), steps) : 1;
  const go = (n: number) => {
    if (!c) return;
    setParams({ step: String(n) });
    window.scrollTo({ top: 0 });
  };
  const back = () => go(step - 1);
  const next = () => go(step + 1);

  let content;
  if (step === 1 || !c) {
    content = <AudienceStep campaign={c} passedIds={parseIds(params.get("company_ids"))} onNext={next} />;
  } else if (step === 2) {
    content = <TemplateStep campaign={c} onBack={back} onNext={next} />;
  } else if (step === 3) {
    content = <PersonalizeStep campaign={c} onBack={back} onNext={next} />;
  } else if (step === 4) {
    content = <ScheduleStep campaign={c} onBack={back} onNext={next} />;
  } else if (step === 5) {
    content = <ReviewStep campaign={c} onBack={back} onNext={next} />;
  } else {
    content = <LaunchStep campaign={c} onBack={back} onReview={() => go(5)} />;
  }

  return (
    <div>
      {header}
      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <StepRail steps={steps} current={step} onSelect={go} />
        <div key={`${c?.id ?? "new"}:${step}`} className="min-w-0">
          {content}
        </div>
      </div>
    </div>
  );
}
