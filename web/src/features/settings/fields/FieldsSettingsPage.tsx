import { ListPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AdminNotice } from "@/features/settings/components/SettingsSection";
import { ENTITY_TYPES, useDeleteCustomField } from "@/features/settings/fields/api";
import { FieldForm } from "@/features/settings/fields/FieldForm";
import { tf } from "@/features/settings/fields/i18n";
import { useCustomFields, useIsAdmin } from "@/features/shared-crm/api";
import { crm } from "@/features/shared-crm/i18n";
import type { CustomField, EntityType } from "@/features/shared-crm/types";
import { useDelayedFlag } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import { useNewRecordShortcut } from "@/lib/shortcuts/useShortcut";

function OptionsPreview({ options }: { options: string[] | null }) {
  if (!options?.length) return <span className="text-faint">{crm.common.none}</span>;
  const shown = options.slice(0, 3);
  return (
    <span className="flex flex-wrap items-center gap-1">
      {shown.map((o) => (
        <span key={o} className="rounded-sm bg-surface-2 px-1.5 py-0.5 text-meta" dir="auto">
          {o}
        </span>
      ))}
      {options.length > shown.length ? (
        <span className="text-meta text-muted-foreground tabular">{tf.moreOptions(options.length - shown.length)}</span>
      ) : null}
    </span>
  );
}

function FieldsTable({
  entity,
  isAdmin,
  onEdit,
  onDelete,
  onCreate,
}: {
  entity: EntityType;
  isAdmin: boolean;
  onEdit: (f: CustomField) => void;
  onDelete: (f: CustomField) => void;
  onCreate: () => void;
}) {
  const fields = useCustomFields(entity);
  const showSkeleton = useDelayedFlag(fields.isPending);
  const list = [...(fields.data ?? [])].sort((a, b) => a.order - b.order || a.label_ar.localeCompare(b.label_ar, "ar"));
  const entityLabel = tf.entities[entity] ?? entity;

  if (fields.isPending) {
    return showSkeleton ? (
      <div className="flex flex-col gap-2" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    ) : null;
  }
  if (fields.isError) return <ErrorState error={fields.error} onRetry={() => void fields.refetch()} />;
  if (!list.length) {
    return (
      <EmptyState
        compact
        icon={ListPlus}
        title={tf.empty}
        description={tf.emptyHint}
        action={
          isAdmin ? (
            <Button onClick={onCreate}>
              <Plus aria-hidden />
              {tf.newField}
            </Button>
          ) : null
        }
      />
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table aria-label={tf.tableLabel(entityLabel)}>
        <TableHeader className="bg-surface-2">
          <TableRow>
            <TableHead className="w-16 px-3 text-meta text-muted-foreground">{tf.cols.order}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tf.cols.label}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tf.cols.key}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tf.cols.type}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tf.cols.options}</TableHead>
            <TableHead className="px-3 text-meta text-muted-foreground">{tf.cols.required}</TableHead>
            {isAdmin ? (
              <TableHead className="px-3">
                <span className="sr-only">{tf.cols.actions}</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map((f) => (
            <TableRow key={f.id} data-testid="field-row">
              <TableCell className="px-3 tabular">{f.order}</TableCell>
              <TableCell className="px-3 font-medium" dir="auto">
                {f.label_ar}
              </TableCell>
              <TableCell className="px-3">
                <Ltr className="font-mono text-meta">{f.key}</Ltr>
              </TableCell>
              <TableCell className="px-3">{tf.types[f.type] ?? f.type}</TableCell>
              <TableCell className="px-3">
                <OptionsPreview options={f.options} />
              </TableCell>
              <TableCell className="px-3">
                {f.is_required ? (
                  <StatusChip tone="info" label={tf.requiredChip} />
                ) : (
                  <span className="text-meta text-muted-foreground">{tf.optionalText}</span>
                )}
              </TableCell>
              {isAdmin ? (
                <TableCell className="px-3">
                  <span className="flex justify-end gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label={tf.edit(f.label_ar)} onClick={() => onEdit(f)}>
                      <Pencil aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tf.remove(f.label_ar)}
                      onClick={() => onDelete(f)}
                      className="text-bad hover:text-bad"
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </span>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** /settings/fields: custom field definitions per record type (company / contact / deal). */
export default function FieldsSettingsPage() {
  const isAdmin = useIsAdmin();
  const [entity, setEntity] = useState<EntityType>("company");
  const fields = useCustomFields(entity);
  const del = useDeleteCustomField();
  const [editing, setEditing] = useState<CustomField | "new" | null>(null);
  const [deleting, setDeleting] = useState<CustomField | null>(null);
  useNewRecordShortcut(() => setEditing("new"), isAdmin);

  const orders = (fields.data ?? []).map((f) => f.order);
  const nextOrder = orders.length ? Math.max(...orders) + 1 : 0;

  return (
    <section aria-labelledby="fields-title" className="flex flex-col gap-4">
      <title>{`${tf.title} · ${ar.app.name}`}</title>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="fields-title" className="text-section font-semibold">
            {tf.title}
          </h2>
          <p className="text-sm text-muted-foreground">{tf.description}</p>
        </div>
        {isAdmin ? (
          <Button onClick={() => setEditing("new")}>
            <Plus aria-hidden />
            {tf.newField}
          </Button>
        ) : null}
      </div>
      {!isAdmin ? <AdminNotice /> : null}

      <Tabs
        value={entity}
        onValueChange={(v) => {
          const e = ENTITY_TYPES.find((x) => x === v);
          if (e) setEntity(e);
        }}
      >
        <TabsList aria-label={tf.entitiesLabel}>
          {ENTITY_TYPES.map((e) => (
            <TabsTrigger key={e} value={e} className="px-4">
              {tf.entities[e]}
            </TabsTrigger>
          ))}
        </TabsList>
        {ENTITY_TYPES.map((e) => (
          <TabsContent key={e} value={e} className="pt-2">
            <FieldsTable
              entity={e}
              isAdmin={isAdmin}
              onEdit={setEditing}
              onDelete={setDeleting}
              onCreate={() => setEditing("new")}
            />
          </TabsContent>
        ))}
      </Tabs>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {editing ? (
            <FieldForm
              key={editing === "new" ? `new-${entity}` : editing.id}
              entity={editing === "new" ? entity : editing.entity_type}
              field={editing === "new" ? null : editing}
              nextOrder={nextOrder}
              onDone={() => setEditing(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={tf.deleteTitle}
        description={deleting ? tf.deleteBody(deleting.label_ar) : undefined}
        confirmLabel={crm.common.delete}
        variant="danger"
        onConfirm={() =>
          deleting ? del.mutateAsync(deleting.id).then(() => toast.success(tf.deleted)) : undefined
        }
      />
    </section>
  );
}
