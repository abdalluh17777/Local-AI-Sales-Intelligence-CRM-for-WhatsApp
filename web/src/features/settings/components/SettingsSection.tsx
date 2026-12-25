import { ShieldAlert } from "lucide-react";
import { useId, type FormEventHandler, type ReactNode } from "react";

import { SavedChip } from "@/components/SavedChip";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

interface SettingsSectionProps {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
  saving: boolean;
  /** Last save succeeded and nothing changed since: shows "تم الحفظ". */
  saved: boolean;
  dirty: boolean;
  readOnly?: boolean;
  className?: string;
  testId?: string;
}

/** One settings section = one card = one form with its own save button and "تم الحفظ" chip (DESIGN.md 4.12). */
export function SettingsSection({
  title,
  description,
  children,
  onSubmit,
  saving,
  saved,
  dirty,
  readOnly,
  className,
  testId,
}: SettingsSectionProps) {
  const titleId = useId();
  return (
    <form
      onSubmit={onSubmit}
      aria-labelledby={titleId}
      noValidate
      data-testid={testId}
      className={cn("flex flex-col rounded-xl border bg-card", className)}
    >
      <div className="flex flex-col gap-1 px-4 pt-4">
        <h2 id={titleId} className="text-title font-semibold">
          {title}
        </h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      <fieldset disabled={readOnly || saving} className="flex min-w-0 flex-col gap-4 p-4">
        {children}
      </fieldset>
      {!readOnly ? (
        <div className="flex items-center justify-end gap-3 border-t px-4 py-3">
          <SavedChip visible={saved && !dirty} />
          {dirty ? <span className="text-meta text-warn">{ar.common.unsavedChanges}</span> : null}
          <Button type="submit" disabled={!dirty || saving}>
            {saving ? ar.common.saving : ar.common.save}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function AdminNotice() {
  return (
    <p className="flex items-center gap-2 rounded-lg border bg-surface-2 px-3 py-2 text-sm text-muted-foreground">
      <ShieldAlert className="size-4 shrink-0" aria-hidden />
      {ar.common.adminOnly}
    </p>
  );
}

export function SettingsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      {[0, 1].map((i) => (
        <div key={i} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-2/3" />
        </div>
      ))}
    </div>
  );
}
