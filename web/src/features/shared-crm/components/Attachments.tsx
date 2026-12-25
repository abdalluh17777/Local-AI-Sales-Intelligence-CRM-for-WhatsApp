// Attachments: a drop zone / file button that uploads with progress (XMLHttpRequest), and a grid of files with
// download and delete. A rejected extension shows the API's allow-list.

import { useQueryClient } from "@tanstack/react-query";
import { Download, File as FileIcon, FileSpreadsheet, FileText, Paperclip, Trash2, Upload } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  attachmentDownloadUrl,
  crmKeys,
  uploadAttachment,
  useAttachments,
  useDeleteAttachment,
} from "@/features/shared-crm/api";
import { RelativeTime } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Attachment, EntityType } from "@/features/shared-crm/types";
import { errorMessage, isApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

function rejectionMessage(err: unknown): string {
  if (isApiError(err)) {
    const detail = err.detail as { allowed?: string[] } | null | undefined;
    if (err.code === "file_type_not_allowed" && detail?.allowed?.length)
      return crm.attachments.notAllowed(detail.allowed.join("، "));
    if (err.code === "too_large") return crm.attachments.tooLarge;
  }
  return errorMessage(err);
}

interface UploaderProps {
  entityType: EntityType;
  entityId: string;
  onUploaded?: (att: Attachment) => void;
  /** "zone" = dashed drop area; "button" = a compact button (inline in forms). */
  variant?: "zone" | "button";
  className?: string;
}

export function AttachmentUploader({ entityType, entityId, onUploaded, variant = "zone", className }: UploaderProps) {
  const qc = useQueryClient();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  async function upload(files: FileList | File[] | null) {
    if (!files) return;
    setError(null);
    for (const file of Array.from(files)) {
      setProgress({ name: file.name, pct: 0 });
      try {
        const att = await uploadAttachment(entityType, entityId, file, (pct) => setProgress({ name: file.name, pct }));
        toast.success(crm.attachments.uploaded);
        onUploaded?.(att);
      } catch (err) {
        setError(rejectionMessage(err));
      }
    }
    setProgress(null);
    if (inputRef.current) inputRef.current.value = "";
    void qc.invalidateQueries({ queryKey: crmKeys.attachments(entityType, entityId) });
    void qc.invalidateQueries({ queryKey: ["activities"] });
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    void upload(e.dataTransfer.files);
  }

  const input = (
    <input
      ref={inputRef}
      id={inputId}
      type="file"
      multiple
      className="sr-only"
      aria-label={crm.attachments.upload}
      data-testid="attachment-input"
      onChange={(e) => void upload(e.target.files)}
    />
  );

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {variant === "zone" ? (
        <label
          htmlFor={inputId}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-card px-4 py-6 text-center text-sm text-muted-foreground transition-colors hover:bg-surface-2",
            over && "border-brand bg-brand-soft",
          )}
        >
          <Upload className="size-6" aria-hidden />
          {crm.attachments.drop}
          {input}
        </label>
      ) : (
        <span>
          <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
            <Paperclip aria-hidden />
            {crm.activities.attach}
          </Button>
          {input}
        </span>
      )}
      {progress ? (
        <div role="status" className="flex flex-col gap-1 text-meta text-muted-foreground">
          <span dir="auto">{crm.attachments.uploading(progress.name, progress.pct)}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <span className="block h-full bg-primary transition-[width]" style={{ width: `${progress.pct}%` }} />
          </span>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-meta text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function iconFor(att: Attachment) {
  const n = att.file_name.toLowerCase();
  if (/\.(xlsx|xls|csv)$/.test(n)) return FileSpreadsheet;
  if (/\.(pdf|docx?|txt|md)$/.test(n)) return FileText;
  return FileIcon;
}

/** Grid of an entity's files with upload, download and delete. */
export function AttachmentsPanel({ entityType, entityId }: { entityType: EntityType; entityId: string }) {
  const list = useAttachments(entityType, entityId);
  const del = useDeleteAttachment();
  const [deleting, setDeleting] = useState<Attachment | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <AttachmentUploader entityType={entityType} entityId={entityId} />
      {list.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data?.length ? (
        <EmptyState compact icon={Paperclip} title={crm.attachments.empty} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={crm.attachments.title}>
          {list.data.map((att) => {
            const Icon = iconFor(att);
            return (
              <li
                key={att.id}
                className="flex min-w-0 items-start gap-3 rounded-xl border bg-card p-3"
                data-testid="attachment-item"
              >
                <Icon className="mt-0.5 size-6 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" dir="auto" title={att.file_name}>
                    {att.file_name}
                  </p>
                  <p className="text-meta text-muted-foreground tabular">
                    {att.size !== null && att.size !== undefined ? crm.bytes(att.size) : "—"} ·{" "}
                    <RelativeTime value={att.created_at} />
                  </p>
                </div>
                <div className="flex shrink-0 items-center">
                  <Button asChild variant="ghost" size="icon-sm" aria-label={`${crm.common.download} ${att.file_name}`}>
                    <a href={attachmentDownloadUrl(att)} download={att.file_name}>
                      <Download aria-hidden />
                    </a>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${crm.common.delete} ${att.file_name}`}
                    onClick={() => setDeleting(att)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={crm.common.confirmDelete}
        description={deleting ? crm.attachments.deleteQuestion(deleting.file_name) : undefined}
        variant="danger"
        confirmLabel={crm.common.delete}
        onConfirm={() => (deleting ? del.mutateAsync(deleting) : undefined)}
      />
    </div>
  );
}
