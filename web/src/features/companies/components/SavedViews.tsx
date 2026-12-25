import { Bookmark, EllipsisVertical, Save, Share2, Trash2, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { companiesText } from "@/features/companies/i18n";
import { useDeleteView, useSaveView, useViews } from "@/features/shared-crm/api";
import { Field } from "@/features/shared-crm/components/bits";
import type { SavedView, ViewCreate } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

const t = companiesText.views;

export type ViewSnapshot = Pick<ViewCreate, "filters_json" | "columns_json" | "sort_json">;

interface SavedViewsProps {
  entity: string;
  activeId: string | null;
  onSelect: (view: SavedView | null) => void;
  /** Current grid state to store in a view. */
  snapshot: () => ViewSnapshot;
}

/** Saved views as tabs above the grid (DESIGN 4.3) with save / update / share / delete. */
export function SavedViews({ entity, activeId, onSelect, snapshot }: SavedViewsProps) {
  const views = useViews(entity);
  const save = useSaveView(entity);
  const del = useDeleteView(entity);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = views.data ?? [];
  const active = list.find((v) => v.id === activeId) ?? null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(ar.validation.required);
      return;
    }
    save.mutate(
      { entity_type: entity as ViewCreate["entity_type"], name: name.trim(), is_shared: shared, ...snapshot() },
      {
        onSuccess: (view) => {
          toast.success(t.saved);
          setSaving(false);
          onSelect(view);
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <nav aria-label={t.label} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-0.5">
        <ViewTab label={t.all} active={!active} onClick={() => onSelect(null)} />
        {list.map((v) => (
          <ViewTab
            key={v.id}
            label={v.name}
            active={v.id === activeId}
            shared={v.is_shared}
            onClick={() => onSelect(v)}
          />
        ))}
      </nav>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" aria-label={t.actions}>
            <Bookmark aria-hidden />
            <EllipsisVertical className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            onSelect={() => {
              setName("");
              setShared(false);
              setError(null);
              setSaving(true);
            }}
          >
            <Save aria-hidden />
            {t.saveNew}
          </DropdownMenuItem>
          {active?.is_owner ? (
            <>
              <DropdownMenuItem
                onSelect={() =>
                  save.mutate({ id: active.id, ...snapshot() }, { onSuccess: () => toast.success(t.updated) })
                }
              >
                <Save aria-hidden />
                {t.update}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => save.mutate({ id: active.id, is_shared: !active.is_shared })}>
                <Share2 aria-hidden />
                {active.is_shared ? t.unshare : t.share}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                <Trash2 aria-hidden />
                {t.delete}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={saving} onOpenChange={setSaving}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t.saveTitle}</DialogTitle>
            <DialogDescription>{t.saveHint}</DialogDescription>
          </DialogHeader>
          <form id="save-view" onSubmit={submit} className="flex flex-col gap-3">
            <Field label={t.name} required error={error}>
              {(id) => (
                <Input id={id} value={name} onChange={(e) => setName(e.target.value)} className="bidi-auto" autoFocus />
              )}
            </Field>
            <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <Label htmlFor="view-shared">{t.share}</Label>
              <Switch id="view-shared" checked={shared} onCheckedChange={setShared} />
            </div>
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaving(false)}>
              {ar.common.cancel}
            </Button>
            <Button type="submit" form="save-view" disabled={save.isPending}>
              {ar.common.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t.delete}
        description={active ? t.deleteQuestion(active.name) : undefined}
        variant="danger"
        confirmLabel={t.delete}
        onConfirm={() =>
          active
            ? del.mutateAsync(active.id).then(() => {
                toast.success(t.deleted);
                onSelect(null);
              })
            : undefined
        }
      />
    </div>
  );
}

function ViewTab({
  label,
  active,
  shared,
  onClick,
}: {
  label: string;
  active: boolean;
  shared?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground",
        active && "bg-brand-soft font-medium text-foreground",
      )}
    >
      <span dir="auto">{label}</span>
      {shared ? (
        <>
          <Users className="size-3.5" aria-hidden />
          <span className="sr-only">{t.shared}</span>
        </>
      ) : null}
    </button>
  );
}
