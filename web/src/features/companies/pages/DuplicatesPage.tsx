import { ArrowRight, Copy, GitMerge } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { ClassBadge } from "@/components/ClassBadge";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useDuplicates, useMergeCompanies } from "@/features/companies/api";
import { LifecycleChip } from "@/features/companies/components/LifecycleChip";
import { companiesText } from "@/features/companies/i18n";
import { useIsAdmin } from "@/features/shared-crm/api";
import { crm } from "@/features/shared-crm/i18n";
import type { DuplicateCompany, DuplicateGroup } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatDate } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const t = companiesText.dup;
const MERGE_FIELDS = ["name", "city", "website", "audit_class", "lifecycle_stage"] as const;
type MergeField = (typeof MERGE_FIELDS)[number];

function display(c: DuplicateCompany, field: MergeField): string {
  if (field === "lifecycle_stage") return crm.lifecycle[c.lifecycle_stage] ?? c.lifecycle_stage;
  return c[field] ?? "—";
}

function MergeDialog({ group, onClose }: { group: DuplicateGroup; onClose: () => void }) {
  const merge = useMergeCompanies();
  const [primary, setPrimary] = useState(group.companies[0]?.id ?? "");
  const [winners, setWinners] = useState<Partial<Record<MergeField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const winnerOf = (f: MergeField) => winners[f] ?? primary;

  function submit() {
    const field_choices: Record<string, string> = {};
    for (const f of MERGE_FIELDS) if (winnerOf(f) !== primary) field_choices[f] = winnerOf(f);
    merge.mutate(
      {
        primary_id: primary,
        duplicate_ids: group.companies.map((c) => c.id).filter((id) => id !== primary),
        field_choices,
      },
      {
        onSuccess: (res) => {
          toast.success(t.merged(res.merged_ids.length));
          onClose();
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t.mergeTitle}</DialogTitle>
          <DialogDescription>{t.mergeDescription}</DialogDescription>
        </DialogHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t.mergeTitle}>
            <thead>
              <tr className="bg-surface-2 text-meta text-muted-foreground">
                <th scope="col" className="px-3 py-2 text-start font-semibold">
                  {t.field}
                </th>
                {group.companies.map((c) => (
                  <th key={c.id} scope="col" className="px-3 py-2 text-start font-semibold">
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="primary"
                        checked={primary === c.id}
                        onChange={() => {
                          setPrimary(c.id);
                          setWinners({});
                        }}
                        aria-label={`${t.primary}: ${c.name}`}
                      />
                      <span className={cn("truncate", primary === c.id && "text-foreground")} dir="auto">
                        {c.name}
                      </span>
                      {primary === c.id ? (
                        <span className="rounded-sm bg-brand-soft px-1.5 text-brand">{t.primary}</span>
                      ) : null}
                    </label>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MERGE_FIELDS.map((f) => (
                <tr key={f} className="border-t">
                  <th scope="row" className="px-3 py-2 text-start font-medium text-muted-foreground">
                    {t.fields[f] ?? f}
                  </th>
                  {group.companies.map((c) => (
                    <td key={c.id} className="px-3 py-2">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={`field-${f}`}
                          checked={winnerOf(f) === c.id}
                          onChange={() => setWinners((w) => ({ ...w, [f]: c.id }))}
                          aria-label={`${t.fields[f] ?? f}: ${display(c, f)} (${c.name})`}
                        />
                        <span dir="auto" className="break-words">
                          {f === "website" && c.website ? <Ltr>{c.website}</Ltr> : display(c, f)}
                        </span>
                      </label>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {crm.common.cancel}
          </Button>
          <Button onClick={submit} disabled={merge.isPending || !primary}>
            <GitMerge aria-hidden />
            {merge.isPending ? crm.common.saving : t.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** /companies/duplicates: groups of similar companies and a merge dialog (primary + per-field winner). */
export default function DuplicatesPage() {
  const [archived, setArchived] = useState(false);
  const dups = useDuplicates(archived);
  const [merging, setMerging] = useState<DuplicateGroup | null>(null);
  const showSkeleton = useDelayedFlag(dups.isPending);
  const isAdmin = useIsAdmin();

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4">
      <PageHeader
        title={t.title}
        description={t.description}
        className="mb-0"
        actions={
          <Button variant="outline" asChild>
            <Link to="/companies">
              <ArrowRight className="ltr:rotate-180" aria-hidden />
              {t.back}
            </Link>
          </Button>
        }
      />
      <div className="flex items-center gap-2">
        <Switch id="dup-archived" checked={archived} onCheckedChange={setArchived} />
        <Label htmlFor="dup-archived">{t.includeArchived}</Label>
      </div>
      {dups.isPending ? (
        showSkeleton ? (
          <div className="flex flex-col gap-3">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-32 rounded-xl" />
            ))}
          </div>
        ) : null
      ) : dups.isError ? (
        <ErrorState error={dups.error} onRetry={() => void dups.refetch()} />
      ) : !dups.data.groups.length ? (
        <EmptyState icon={Copy} title={t.empty} description={t.emptyHint} />
      ) : (
        <ol className="flex flex-col gap-4">
          {dups.data.groups.map((g, i) => (
            <li
              key={g.companies.map((c) => c.id).join("-")}
              className="rounded-xl border bg-card"
              data-testid="duplicate-group"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-title font-semibold">{t.group(i + 1)}</h2>
                  {g.reasons.map((r) => (
                    <span key={r} className="rounded-sm bg-warn-soft px-2 py-0.5 text-meta text-warn">
                      {t.reasons[r] ?? r}
                    </span>
                  ))}
                </div>
                {/* Merging archives the duplicates and re-points their records: admin-only (403 for operators). */}
                <Button
                  size="sm"
                  onClick={() => setMerging(g)}
                  disabled={!isAdmin}
                  title={isAdmin ? undefined : t.mergeAdminOnly}
                  data-testid="merge-button"
                >
                  <GitMerge aria-hidden />
                  {t.merge}
                </Button>
              </div>
              <ul className="divide-y">
                {g.companies.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                    <ClassBadge value={c.audit_class} />
                    <Link to={`/companies/${c.id}`} className="font-medium hover:underline" dir="auto">
                      {c.name}
                    </Link>
                    <span className="text-muted-foreground">{c.city ?? "—"}</span>
                    <LifecycleChip stage={c.lifecycle_stage} />
                    {c.website ? (
                      <a
                        href={c.website}
                        target="_blank"
                        rel="noreferrer"
                        className="text-meta text-brand hover:underline"
                      >
                        <Ltr>{c.website}</Ltr>
                      </a>
                    ) : null}
                    <span className="ms-auto text-meta text-muted-foreground">
                      {t.created} {formatDate(c.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {merging ? <MergeDialog group={merging} onClose={() => setMerging(null)} /> : null}
    </div>
  );
}
