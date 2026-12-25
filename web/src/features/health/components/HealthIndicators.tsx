import { Link } from "react-router";

import { Ltr } from "@/components/Ltr";
import { StatusDot } from "@/components/StatusDot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHealth, useWaPhones } from "@/features/health/api";
import { gatewayState, isUnreachable, modelState, whatsappAccounts } from "@/features/health/model";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

const pill =
  "inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-surface-2 hover:text-foreground";

/** WhatsApp account dots and the model dot in the top bar (DESIGN.md 2). */
export function HealthIndicators() {
  const health = useHealth();
  const unreachable = health.isError && isUnreachable(health.error);
  const model = modelState(health.data, unreachable);
  const phones = useWaPhones();
  const accounts = whatsappAccounts(health.data, phones);
  const gateway = gatewayState(health.data);
  const gatewayProblem = gateway && gateway.status !== "ok" && gateway.status !== "unknown" ? gateway : null;

  return (
    <div className="flex items-center" data-testid="health-indicators" data-gateway={gateway?.status}>
      {accounts.length === 0 ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to="/settings/whatsapp"
              className={pill}
              aria-label={`${ar.health.whatsapp.label}: ${gatewayProblem?.message ?? ar.health.whatsapp.none}`}
              data-tone={gatewayProblem?.tone ?? "neutral"}
              data-testid="wa-dot"
            >
              <StatusDot tone={gatewayProblem?.tone ?? "neutral"} label={gatewayProblem?.message ?? ar.health.whatsapp.none} />
              <span className="hidden sm:inline" dir="ltr">
                WA
              </span>
            </Link>
          </TooltipTrigger>
          <TooltipContent className="flex max-w-xs flex-col gap-0.5">
            {gatewayProblem ? <span className="font-semibold">{gatewayProblem.message}</span> : null}
            <span>{ar.health.whatsapp.none}</span>
          </TooltipContent>
        </Tooltip>
      ) : (
        accounts.map((a) => (
          <Tooltip key={a.id}>
            <TooltipTrigger asChild>
              <Link
                to="/settings/whatsapp"
                className={pill}
                aria-label={`${ar.health.whatsapp.label} ${a.label}: ${a.stateLabel}${a.problem ? ` — ${a.problem}` : ""}`}
                data-tone={a.tone}
                data-testid="wa-dot"
              >
                <StatusDot tone={a.tone} label={a.stateLabel} />
                <span className="hidden sm:inline" dir="ltr">
                  {a.label}
                </span>
              </Link>
            </TooltipTrigger>
            <TooltipContent className="flex max-w-xs flex-col gap-0.5" data-testid="wa-tooltip">
              <span className="font-semibold">
                <Ltr>{a.label}</Ltr>
                {a.phone ? (
                  <>
                    {" · "}
                    <Ltr>{a.phone}</Ltr>
                  </>
                ) : null}
              </span>
              <span>{a.stateLabel}</span>
              {a.problem ? <span className="font-medium">{a.problem}</span> : null}
              {a.sendsToday !== null ? <span>{ar.health.whatsapp.sendsToday(a.sendsToday, a.dailyCap)}</span> : null}
            </TooltipContent>
          </Tooltip>
        ))
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/settings/ai"
            className={cn(pill)}
            aria-label={`${ar.health.model.label}: ${model.label}`}
            data-testid="model-dot"
            data-tone={model.tone}
          >
            <StatusDot tone={model.tone} label={model.label} />
            <span className="hidden sm:inline" dir="ltr">
              AI
            </span>
          </Link>
        </TooltipTrigger>
        <TooltipContent className="flex max-w-xs flex-col gap-0.5" data-testid="model-tooltip">
          <span className="font-semibold">{model.label}</span>
          {model.hint && model.hint !== model.label ? <span className="opacity-80">{model.hint}</span> : null}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
