import { Pencil, Plus, Search, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TagForm } from "@/features/settings/tags/TagForm";
import { tt } from "@/features/settings/tags/i18n";
import { useDeleteTag, useTags } from "@/features/shared-crm/api";
import { TagChip } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Tag } from "@/features/shared-crm/types";
import { formatDate } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

/** /settings/tags: tags with colour and usage count; create, edit and delete (any signed-in user). */
export default function TagsSettingsPage() {
  const tags = useTags();
  const del = useDeleteTag();
  const showSkeleton = useDelayedFlag(tags.isPending);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Tag | "new" | null>(null);
  const [deleting, setDeleting] = useState<Tag | null>(null);
  useNewRecordShortcut(() => setEditing("new"));

  const all = tags.data ?? [];
  const q = query.trim().toLowerCase();
  const list = q ? all.filter((t) => t.name.toLowerCase().includes(q)) : all;

  let body;
  if (tags.isPending) {
    body = showSkeleton ? (
      <div className="flex flex-col gap-2" aria-busy>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    ) : null;
  } else if (tags.isError) {
    body = <ErrorState error={tags.error} onRetry={() => void tags.refetch()} />;
  } else if (!all.length) {
    body = (
      <EmptyState
        icon={Tags}
        title={tt.empty}
        description={tt.emptyHint}
        action={
          <Button onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {tt.newTag}
          </Button>
        }
      />
    );
  } else {
    body = (
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center gap-3 border-b px-3 py-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="search"
              aria-label={tt.search}
              placeholder={tt.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="bidi-auto h-8 ps-8"
              data-page-search
            />
          </div>
          <span className="text-meta text-muted-foreground">{tt.count(list.length)}</span>
        </div>
        <Table aria-label={tt.tableLabel}>
          <TableHeader className="bg-surface-2">
            <TableRow>
              <TableHead className="px-3 text-meta text-muted-foreground">{tt.cols.tag}</TableHead>
              <TableHead className="px-3 text-meta text-muted-foreground">{tt.cols.color}</TableHead>
              <TableHead className="px-3 text-meta text-muted-foreground">{tt.cols.usage}</TableHead>
              <TableHead className="px-3 text-meta text-muted-foreground">{tt.cols.created}</TableHead>
              <TableHead className="px-3">
                <span className="sr-only">{tt.cols.actions}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.length ? (
              list.map((t) => (
                <TableRow key={t.id} data-testid="tag-row">
                  <TableCell className="px-3">
                    <TagChip name={t.name} color={t.color} className="text-sm" />
                  </TableCell>
                  <TableCell className="px-3">
                    {t.color ? (
                      <Ltr className="font-mono text-meta text-muted-foreground">{t.color}</Ltr>
                    ) : (
                      <span className="text-meta text-muted-foreground">{tt.noColor}</span>
                    )}
                  </TableCell>
                  <TableCell className="px-3 tabular">{tt.usage(t.usage_count)}</TableCell>
                  <TableCell className="px-3">
                    <time dateTime={t.created_at}>{formatDate(t.created_at)}</time>
                  </TableCell>
                  <TableCell className="px-3">
                    <span className="flex justify-end gap-1">
                      <Button variant="ghost" size="icon-sm" aria-label={tt.edit(t.name)} onClick={() => setEditing(t)}>
                        <Pencil aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tt.remove(t.name)}
                        onClick={() => setDeleting(t)}
                        className="text-bad hover:text-bad"
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={5} className="px-3 py-6 text-center text-muted-foreground">
                  {tt.noMatch}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    );
  }

  return (
    <section aria-labelledby="tags-title" className="flex flex-col gap-4">
      <title>{`${tt.title} · ${ar.app.name}`}</title>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="tags-title" className="text-section font-semibold">
            {tt.title}
          </h2>
          <p className="text-sm text-muted-foreground">{tt.description}</p>
        </div>
        <Button onClick={() => setEditing("new")}>
          <Plus aria-hidden />
          {tt.newTag}
        </Button>
      </div>
      {body}

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-md">
          {editing ? (
            <TagForm key={editing === "new" ? "new" : editing.id} tag={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={tt.deleteTitle}
        description={deleting ? tt.deleteBody(deleting.name, deleting.usage_count) : undefined}
        confirmLabel={crm.common.delete}
        variant="danger"
        onConfirm={() => (deleting ? del.mutateAsync(deleting.id).then(() => toast.success(tt.deleted)) : undefined)}
      />
    </section>
  );
}
