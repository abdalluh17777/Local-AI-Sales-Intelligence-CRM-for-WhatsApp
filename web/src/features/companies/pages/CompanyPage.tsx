import { useLocation, useNavigate, useParams } from "react-router";

import { ErrorState } from "@/components/ErrorState";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCompany } from "@/features/companies/api";
import { CompanyHeader } from "@/features/companies/components/CompanyHeader";
import {
  AuditTab,
  ContactsTab,
  ConversationsTab,
  DealsTab,
  MemoryTab,
  TasksTab,
} from "@/features/companies/components/CompanyTabs";
import { CustomFieldsEditor } from "@/features/companies/components/CustomFieldsEditor";
import { CompanyAiPanel } from "@/features/companies/components/CompanyAiPanel";
import { IntakeRequestsCard } from "@/features/companies/components/IntakeRequestsCard";
import { companiesText } from "@/features/companies/i18n";
import { useIsAdmin, useUserNames } from "@/features/shared-crm/api";
import { AttachmentsPanel } from "@/features/shared-crm/components/Attachments";
import { InfoRow, Panel } from "@/features/shared-crm/components/bits";
import { ResearchCards } from "@/features/shared-crm/components/ResearchCards";
import { Timeline } from "@/features/shared-crm/components/Timeline";
import { crm } from "@/features/shared-crm/i18n";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import type { CompanyDetail } from "@/features/shared-crm/types";
import { isApiError } from "@/lib/api/client";
import { formatDate, formatNumber } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { VoiceMemoButton } from "@/features/voice/VoiceMemoButton";

const t = companiesText.page;
const TABS = [
  "overview",
  "contacts",
  "conversations",
  "timeline",
  "deals",
  "tasks",
  "files",
  "memory",
  "audit",
] as const;
type TabKey = (typeof TABS)[number];

function Overview({ company }: { company: CompanyDetail }) {
  const userName = useUserNames();
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <ResearchCards company={company} />
        <CustomFieldsEditor companyId={company.id} />
      </div>
      <div className="flex min-w-0 flex-col gap-4 self-start">
      <Panel title={t.details}>
        <dl className="grid gap-3">
          <InfoRow label={t.legalName}>{company.legal_name ?? "—"}</InfoRow>
          <InfoRow label={t.type}>{company.type ?? "—"}</InfoRow>
          <InfoRow label={companiesText.columns.city}>{company.city ?? "—"}</InfoRow>
          <InfoRow label={t.region}>{company.region ?? "—"}</InfoRow>
          <InfoRow label={t.decision}>{company.targeting_decision ?? "—"}</InfoRow>
          <InfoRow label={t.owner}>{userName(company.owner_user_id) ?? crm.common.unassigned}</InfoRow>
          <InfoRow label={t.source}>{company.source ?? "—"}</InfoRow>
          <InfoRow label={t.created}>{formatDate(company.created_at)}</InfoRow>
          <InfoRow label={`${t.counts.openTasks} · ${t.counts.deals} · ${t.counts.conversations}`}>
            <span className="tabular">
              {formatNumber(company.counts.open_tasks)} · {formatNumber(company.counts.deals)} ·{" "}
              {formatNumber(company.counts.conversations)}
            </span>
          </InfoRow>
        </dl>
      </Panel>
      <CompanyAiPanel company={company} />
      </div>
    </div>
  );
}

function PageSkeleton() {
  const show = useDelayedFlag(true);
  if (!show) return null;
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <Skeleton className="h-9 w-80" />
      <Skeleton className="h-20 w-full rounded-xl" />
      <Skeleton className="h-9 w-full" />
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
    </div>
  );
}

/** ملف الشركة: header and tabs kept in the URL hash (#contacts, #timeline …) (DESIGN 4.3). */
export default function CompanyPage() {
  useCrmLiveRefresh();
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();
  const company = useCompany(id);
  const hash = location.hash.replace("#", "") as TabKey;
  const visibleTabs = TABS.filter((k) => k !== "audit" || isAdmin);
  const tab: TabKey = visibleTabs.includes(hash) ? hash : "overview";

  if (company.isPending) {
    return (
      <div className="mx-auto w-full max-w-[1200px]">
        <PageHeader title={t.title} className="sr-only" />
        <PageSkeleton />
      </div>
    );
  }
  if (company.isError) {
    const missing = isApiError(company.error) && company.error.status === 404;
    return (
      <div className="mx-auto w-full max-w-[1200px]">
        <PageHeader title={t.title} />
        <ErrorState
          title={missing ? t.notFound : undefined}
          error={company.error}
          onRetry={missing ? undefined : () => void company.refetch()}
        />
      </div>
    );
  }
  const c = company.data;

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6">
      <CompanyHeader company={c} />
      <IntakeRequestsCard company={c} />
      <Tabs
        value={tab}
        onValueChange={(v) => void navigate({ hash: v === "overview" ? "" : v }, { replace: true })}
        className="gap-4"
      >
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList variant="line" aria-label={t.tabsLabel} className="h-10 w-max">
            {visibleTabs.map((k) => (
              <TabsTrigger key={k} value={k} className="px-3">
                {t.tabs[k]}
                {k === "tasks" && c.counts.open_tasks ? (
                  <span className="rounded-sm bg-surface-2 px-1 text-meta tabular">
                    {formatNumber(c.counts.open_tasks)}
                  </span>
                ) : null}
                {k === "deals" && c.counts.deals ? (
                  <span className="rounded-sm bg-surface-2 px-1 text-meta tabular">{formatNumber(c.counts.deals)}</span>
                ) : null}
                {k === "contacts" && c.contacts?.length ? (
                  <span className="rounded-sm bg-surface-2 px-1 text-meta tabular">
                    {formatNumber(c.contacts.length)}
                  </span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview">
          <Overview company={c} />
        </TabsContent>
        <TabsContent value="contacts">
          <ContactsTab company={c} />
        </TabsContent>
        <TabsContent value="conversations">
          <ConversationsTab companyId={c.id} />
        </TabsContent>
        <TabsContent value="timeline" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <VoiceMemoButton target={{ companyId: c.id }} />
          </div>
          <Timeline
            filter={{ company_id: c.id }}
            logRefs={{ company_id: c.id }}
            attachTo={{ entityType: "company", entityId: c.id }}
          />
        </TabsContent>
        <TabsContent value="deals">
          <DealsTab company={c} />
        </TabsContent>
        <TabsContent value="tasks">
          <TasksTab company={c} />
        </TabsContent>
        <TabsContent value="files">
          <AttachmentsPanel entityType="company" entityId={c.id} />
        </TabsContent>
        <TabsContent value="memory">
          <MemoryTab companyId={c.id} />
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="audit">
            <AuditTab companyId={c.id} />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
