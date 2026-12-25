// Research fields of a company (research_json, the original workbook columns) rendered as cards
// (DESIGN 4.3: المخاطر قبل التواصل is an amber-soft card placed first), plus the sources and a collapsible
// table of every original field.

import { ChevronDown, ExternalLink, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Ltr } from "@/components/Ltr";
import { formatDate } from "@/lib/format";
import { researchText } from "@/features/shared-crm/format";
import { crm } from "@/features/shared-crm/i18n";
import { hostOf, researchSources } from "@/features/shared-crm/research";
import type { Company } from "@/features/shared-crm/types";
import { cn } from "@/lib/utils";

function Card({
  title,
  children,
  tone,
  className,
  testId,
}: {
  title: string;
  children: ReactNode;
  tone?: "warn" | "brand";
  className?: string;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card p-4",
        tone === "warn" && "border-warn/40 bg-warn-soft",
        tone === "brand" && "border-brand/30 bg-brand-soft",
        className,
      )}
    >
      <h3
        className={cn(
          "flex items-center gap-1.5 text-meta font-semibold text-muted-foreground",
          tone === "warn" && "text-warn",
        )}
      >
        {tone === "warn" ? <TriangleAlert className="size-4" aria-hidden /> : null}
        {title}
      </h3>
      <div className="text-sm leading-[1.7] whitespace-pre-line" dir="auto">
        {children}
      </div>
    </section>
  );
}

export function ResearchCards({ company }: { company: Pick<Company, "research_json" | "targeting_decision"> }) {
  const r = company.research_json ?? {};
  const risks = researchText(r, "المخاطر قبل التواصل", "المخاطر/النواقص");
  const project = researchText(r, "المشروع/الحالة المختصرة", "المشروع/الحالة");
  const activity = researchText(r, "دليل النشاط/المشروع الحديث");
  const action = researchText(r, "الإجراء البيعي المقترح", "الإجراء المقترح");
  const reason = researchText(r, "سبب التصنيف المدقق", "سبب الاختيار");
  const decision = company.targeting_decision ?? researchText(r, "قرار الاستهداف");
  const category = researchText(r, "فئة الجهة المدققة", "فئة الجهة");
  const qualStatus = researchText(r, "حالة التأهيل", "حالة تأهيل وافي");
  const qualEnd = researchText(r, "نهاية التأهيل");
  const sources = researchSources(r);
  const entries = Object.entries(r).filter(([k]) => !k.startsWith("_"));

  if (!entries.length)
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
        {crm.research.empty}
      </p>
    );

  return (
    <div className="flex flex-col gap-4" data-testid="research-cards">
      <div className="grid gap-4 md:grid-cols-2">
        {risks ? (
          <Card title={crm.research.risks} tone="warn" className="md:col-span-2" testId="research-risks">
            {risks}
          </Card>
        ) : null}
        {action ? (
          <Card title={crm.research.action} tone="brand" testId="research-action">
            {action}
          </Card>
        ) : null}
        {project ? <Card title={crm.research.project}>{project}</Card> : null}
        {activity ? <Card title={crm.research.activity}>{activity}</Card> : null}
        {reason ? <Card title={crm.research.reason}>{reason}</Card> : null}
        {decision || category ? (
          <Card title={`${crm.research.decision} · ${crm.research.category}`}>
            <span className="font-medium">{decision ?? "—"}</span>
            {category ? <span className="block text-muted-foreground">{category}</span> : null}
          </Card>
        ) : null}
        {qualStatus || qualEnd ? (
          <Card title={crm.research.qualification}>
            {qualStatus ?? "—"}
            {qualEnd ? (
              <span className="block text-muted-foreground tabular">
                {crm.research.until(/^\d{4}-\d{2}-\d{2}/.test(qualEnd) ? formatDate(qualEnd.slice(0, 10)) : qualEnd)}
              </span>
            ) : null}
          </Card>
        ) : null}
        {sources.length ? (
          <Card title={crm.research.sources}>
            <ul className="flex flex-col gap-1">
              {sources.map((s) => (
                <li key={s.url} className="flex min-w-0 items-center gap-1.5">
                  <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate text-brand hover:underline"
                    title={s.url}
                  >
                    <Ltr>{hostOf(s.url)}</Ltr>
                  </a>
                  <span className="truncate text-meta text-muted-foreground">{s.label}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>

      <details className="group rounded-xl border bg-card" data-testid="research-all">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold">
          <span>
            {crm.research.allFields} <span className="font-normal text-muted-foreground">({entries.length})</span>
          </span>
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="overflow-x-auto border-t">
          <table className="w-full text-sm" aria-label={crm.research.allFields}>
            <caption className="sr-only">{crm.research.allFieldsHint}</caption>
            <thead>
              <tr className="bg-surface-2 text-meta text-muted-foreground">
                <th scope="col" className="w-64 px-3 py-2 text-start font-semibold">
                  {crm.research.field}
                </th>
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {crm.research.value}
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map(([k, v]) => {
                const text =
                  v === null || v === undefined || v === "None" ? "—" : typeof v === "string" ? v : JSON.stringify(v);
                return (
                  <tr key={k} className="border-t align-top">
                    <th scope="row" className="px-3 py-2 text-start font-medium text-muted-foreground" dir="auto">
                      {k}
                    </th>
                    <td className="px-3 py-2 break-words whitespace-pre-line" dir="auto">
                      {/^https?:\/\//.test(text) ? (
                        <a href={text} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                          <Ltr>{text}</Ltr>
                        </a>
                      ) : (
                        text
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
