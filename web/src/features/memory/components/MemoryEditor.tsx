import { FileQuestion, History, RotateCcw, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useCurrentUser } from "@/features/auth/api";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCreateMemory, useDeleteMemory, useMemoryDoc, useUpdateMemory } from "@/features/memory/api";
import { VerifiedBadge } from "@/features/memory/components/badges";
import { DocForm } from "@/features/memory/components/DocForm";
import { createBody, EMPTY_VALUES, isDirty, patchBody, validate, valuesOf, type DocErrors, type DocValues } from "@/features/memory/form-model";
import { tm } from "@/features/memory/i18n";
import { labelOf, wa } from "@/features/shared-wa/i18n";
import type { MemoryDetail, MemoryVersion } from "@/features/shared-wa/types";
import { errorMessage, isApiError } from "@/lib/api/client";
import { formatDate, formatDateTime } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";
import { cn } from "@/lib/utils";

interface EditorProps {
  id: string;
  linkSearch: string;
  now: number;
}

/** End side of the screen: the selected document (or a new one), its versions and actions. */
export function MemoryEditor({ id, linkSearch, now }: EditorProps) {
  if (id === "new") return <NewDoc linkSearch={linkSearch} />;
  return <ExistingDoc id={id} linkSearch={linkSearch} now={now} />;
}

function EditorSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

function ExistingDoc({ id, linkSearch, now }: EditorProps) {
  const query = useMemoryDoc(id);
  const showSkeleton = useDelayedFlag(query.isPending);
  if (query.isPending) return showSkeleton ? <EditorSkeleton /> : null;
  if (query.isError) {
    if (isApiError(query.error) && query.error.status === 404) return <EmptyState compact icon={FileQuestion} title={tm.notFound} />;
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  return <DocEditor key={query.data.id} doc={query.data} linkSearch={linkSearch} now={now} />;
}

function sortVersions(doc: MemoryDetail): MemoryVersion[] {
  const list = doc.versions?.length
    ? doc.versions
    : [{ id: doc.id, version: doc.version, is_active: doc.is_active, title: doc.title, created_at: doc.created_at, created_by: doc.created_by }];
  return list.slice().sort((a, b) => b.version - a.version);
}

function DocEditor({ doc, linkSearch, now }: { doc: MemoryDetail; linkSearch: string; now: number }) {
  const navigate = useNavigate();
  const update = useUpdateMemory();
  const remove = useDeleteMemory();
  const isAdmin = useCurrentUser()?.role === "admin";
  const [initial] = useState<DocValues>(() => valuesOf(doc));
  const [values, setValues] = useState<DocValues>(initial);
  const [errors, setErrors] = useState<DocErrors>({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  const versions = sortVersions(doc);
  const newestVersion = versions[0]?.version ?? doc.version;
  const newestId = versions[0]?.id ?? doc.id;
  const isOld = doc.version < newestVersion;
  const dirty = isDirty(initial, values);

  function change(patch: Partial<DocValues>) {
    setValues((v) => ({ ...v, ...patch }));
    setErrors({});
  }

  function save() {
    const found = validate(values, false);
    setErrors(found);
    if (Object.keys(found).length) return;
    update.mutate(
      { id: doc.id, body: patchBody(initial, values) },
      {
        onSuccess: (saved) => {
          toast.success(tm.saved);
          void navigate(`/memory/${encodeURIComponent(saved.id)}${linkSearch}`, { replace: true });
        },
      },
    );
  }

  function restore() {
    update.mutate(
      { id: doc.id, body: { body_md: doc.body_md } },
      {
        onSuccess: (saved) => {
          toast.success(tm.restored);
          void navigate(`/memory/${encodeURIComponent(saved.id)}${linkSearch}`, { replace: true });
        },
      },
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="memory-editor" data-doc-id={doc.id} data-version={doc.version}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-section font-semibold" dir="auto">
            {doc.title}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
            <span className="rounded-sm bg-surface-2 px-1.5 py-0.5 font-medium text-foreground">{labelOf(wa.memoryKind, doc.kind)}</span>
            <span className="tabular">{tm.meta(doc.version, formatDateTime(doc.created_at))}</span>
            <span>{labelOf(tm.origin, doc.origin)}</span>
            <span>
              {tm.key}: <bdi dir="ltr">{doc.key}</bdi>
            </span>
            {doc.path ? (
              <span>
                {tm.path}: <bdi dir="ltr">{doc.path}</bdi>
              </span>
            ) : null}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <VerifiedBadge verifiedOn={doc.verified_on} now={now} />
            {!doc.is_active && !isOld ? <StatusChip tone="neutral" label={tm.inactive} /> : null}
          </div>
        </div>
        {/* Deleting deactivates every version the model relies on: admin-only in the API (403 for operators). */}
        {!isOld && doc.is_active && isAdmin ? (
          <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)} data-testid="memory-delete">
            <Trash2 aria-hidden />
            {tm.delete}
          </Button>
        ) : null}
      </div>

      {isOld ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-info/30 bg-info-soft p-3 text-sm" data-testid="old-version">
          <History className="size-4 shrink-0 text-info" aria-hidden />
          <p className="min-w-0 flex-1 text-foreground">{tm.oldVersion(doc.version, newestVersion)}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={restore} disabled={update.isPending} data-testid="memory-restore">
              <RotateCcw aria-hidden />
              {tm.restore}
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link to={`/memory/${encodeURIComponent(newestId)}${linkSearch}`}>{tm.openCurrent}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_14rem]">
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!isOld) save();
          }}
        >
          <DocForm values={values} onChange={change} errors={errors} isNew={false} readOnly={isOld} />
          {!isOld ? (
            <div className="flex flex-wrap items-center gap-3 border-t pt-4">
              <Button type="submit" disabled={!dirty || update.isPending} data-testid="memory-save">
                <Save aria-hidden />
                {update.isPending ? tm.saving : tm.save}
              </Button>
              {dirty ? <span className="text-meta text-warn">{tm.unsaved}</span> : null}
              {update.isError ? (
                <p role="alert" className="text-sm text-bad">
                  {errorMessage(update.error)}
                </p>
              ) : null}
            </div>
          ) : update.isError ? (
            <p role="alert" className="text-sm text-bad">
              {errorMessage(update.error)}
            </p>
          ) : null}
        </form>

        <section aria-labelledby="memory-versions" className="flex min-w-0 flex-col gap-2" data-testid="memory-versions">
          <h3 id="memory-versions" className="flex items-center gap-1.5 text-sm font-semibold">
            <History className="size-4 text-muted-foreground" aria-hidden />
            {tm.versions}
          </h3>
          <ol className="flex flex-col gap-1">
            {versions.map((v) => {
              const selected = v.id === doc.id;
              return (
                <li key={v.id}>
                  <Link
                    to={`/memory/${encodeURIComponent(v.id)}${linkSearch}`}
                    aria-current={selected ? "page" : undefined}
                    data-testid="memory-version"
                    data-version={v.version}
                    className={cn(
                      "flex flex-col rounded-md border px-2.5 py-1.5 text-sm hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      selected ? "border-brand/40 bg-brand-soft hover:bg-brand-soft" : "bg-card",
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-medium tabular">{tm.version(v.version)}</span>
                      {v.version === newestVersion && v.is_active ? <StatusChip tone="ok" label={tm.current} /> : null}
                    </span>
                    <span className="text-meta text-muted-foreground tabular">{formatDate(v.created_at)}</span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={tm.deleteTitle}
        description={tm.deleteBody}
        confirmLabel={tm.deleteConfirm}
        variant="danger"
        onConfirm={async () => {
          await remove.mutateAsync(doc.id);
          toast.success(tm.deleted);
          void navigate(`/memory${linkSearch}`);
        }}
      />
    </div>
  );
}

function NewDoc({ linkSearch }: { linkSearch: string }) {
  const navigate = useNavigate();
  const create = useCreateMemory();
  const [values, setValues] = useState<DocValues>(EMPTY_VALUES);
  const [errors, setErrors] = useState<DocErrors>({});

  function save() {
    const found = validate(values, true);
    setErrors(found);
    if (Object.keys(found).length) return;
    create.mutate(createBody(values), {
      onSuccess: (doc) => {
        toast.success(tm.created);
        void navigate(`/memory/${encodeURIComponent(doc.id)}${linkSearch}`, { replace: true });
      },
    });
  }

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="memory-editor"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h2 className="text-section font-semibold">{tm.newTitle}</h2>
      <DocForm
        values={values}
        onChange={(patch) => {
          setValues((v) => ({ ...v, ...patch }));
          setErrors({});
        }}
        errors={errors}
        isNew
        readOnly={false}
      />
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        <Button type="submit" disabled={create.isPending} data-testid="memory-save">
          <Save aria-hidden />
          {create.isPending ? tm.saving : tm.create}
        </Button>
        {create.isError ? (
          <p role="alert" className="text-sm text-bad">
            {errorMessage(create.error)}
          </p>
        ) : null}
      </div>
    </form>
  );
}
