import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Ban, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DataTableShell } from "@/components/DataTableShell";
import { EmptyState } from "@/components/EmptyState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/features/auth/api";
import { waKeys } from "@/features/shared-wa/api";
import { Field, RelativeTime, SimpleSelect } from "@/features/shared-wa/components/form";
import { Pager } from "@/features/shared-wa/components/Pager";
import type { BlockCreate, BlockEntry, Page } from "@/features/shared-wa/types";
import { useLiveInvalidate } from "@/features/shared-wa/live";
import { api, errorMessage } from "@/lib/api/client";
import { useDebouncedValue } from "@/lib/hooks";
import { ar } from "@/lib/i18n/ar";
import type { Tone } from "@/lib/status";

const t = {
  title: "قائمة المنع",
  description: "أرقام لا يُرسل إليها أبداً: طلبات إلغاء الاشتراك، والإضافات اليدوية، والأرقام المرتدة.",
  add: "إضافة رقم",
  addTitle: "إضافة رقم إلى قائمة المنع",
  addDescription: "لن تُرسل إليه رسائل حملات ولا تسلسلات ولا ردود يدوية.",
  value: "الرقم",
  valueHint: "رقم جوال بأي صيغة سعودية أو معرّف واتساب.",
  reason: "السبب",
  source: "المصدر",
  date: "تاريخ الإضافة",
  search: "ابحث برقم أو سبب…",
  allSources: "كل المصادر",
  remove: "إزالة",
  removeTitle: (v: string) => `إزالة ${v} من قائمة المنع؟`,
  removeBody: "سيصبح بالإمكان مراسلة هذا الرقم مجدداً. لا تُزل رقماً طلب صاحبه التوقف.",
  removed: "أُزيل الرقم من قائمة المنع",
  added: "أُضيف الرقم إلى قائمة المنع",
  empty: "قائمة المنع فارغة",
  emptyHint: "تُضاف الأرقام تلقائياً عند طلب العميل التوقف، ويمكنك إضافة رقم يدوياً.",
  table: "الأرقام الممنوعة",
  actions: "إجراءات",
  sources: { opt_out_keyword: "طلب إلغاء الاشتراك", manual: "إضافة يدوية", bounce: "رقم مرتد" } as Record<string, string>,
};

const SOURCE_TONE: Record<string, Tone> = { opt_out_keyword: "bad", manual: "neutral", bounce: "warn" };
const PAGE_SIZE = 25;

function useBlocklist(params: { q: string; source: string | null; page: number }) {
  return useQuery({
    queryKey: waKeys.blocklist(params),
    queryFn: ({ signal }) =>
      api.get<Page<BlockEntry>>("/api/blocklist", {
        query: { q: params.q, source: params.source, page: params.page, page_size: PAGE_SIZE, sort: "-created_at" },
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

function AddDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const add = useMutation({
    mutationFn: (body: BlockCreate) => api.post<BlockEntry>("/api/blocklist", body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["blocklist"] });
      toast.success(t.added);
      setValue("");
      setReason("");
      onOpenChange(false);
    },
    meta: { silent: true },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t.addTitle}</DialogTitle>
          <DialogDescription>{t.addDescription}</DialogDescription>
        </DialogHeader>
        <form
          id="block-add"
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate({ value: value.trim(), reason: reason.trim() || null });
          }}
        >
          <Field label={t.value} hint={t.valueHint} required error={add.isError ? errorMessage(add.error) : undefined}>
            {(id) => <Input id={id} dir="ltr" inputMode="tel" className="text-end" value={value} onChange={(e) => setValue(e.target.value)} placeholder="05XXXXXXXX" />}
          </Field>
          <Field label={t.reason}>
            {(id) => <Input id={id} dir="auto" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />}
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {ar.common.cancel}
          </Button>
          <Button type="submit" form="block-add" disabled={!value.trim() || add.isPending}>
            {add.isPending ? ar.common.saving : ar.common.add}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** الإعدادات › قائمة المنع: table (value, reason, source, date), manual add, remove (admin). */
export default function BlocklistSettingsPage() {
  const qc = useQueryClient();
  const isAdmin = useCurrentUser()?.role === "admin";
  const [q, setQ] = useState("");
  const [source, setSource] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<BlockEntry | null>(null);
  const term = useDebouncedValue(q.trim(), 250);
  const list = useBlocklist({ q: term, source, page });
  useLiveInvalidate(["contact.opted_out"], [["blocklist"]]);
  const remove = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/blocklist/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["blocklist"] });
      toast.success(t.removed);
    },
  });

  const columns = useMemo<ColumnDef<BlockEntry>[]>(
    () => [
      {
        id: "value",
        header: t.value,
        cell: ({ row }) => <Ltr className="tabular">{row.original.value_e164 ?? row.original.wa_jid ?? "—"}</Ltr>,
      },
      { id: "reason", header: t.reason, cell: ({ row }) => <span dir="auto">{row.original.reason ?? "—"}</span> },
      {
        id: "source",
        header: t.source,
        cell: ({ row }) => <StatusChip tone={SOURCE_TONE[row.original.source] ?? "neutral"} label={t.sources[row.original.source] ?? row.original.source} />,
      },
      { id: "date", header: t.date, cell: ({ row }) => <RelativeTime value={row.original.created_at} /> },
      {
        id: "actions",
        header: () => <span className="sr-only">{t.actions}</span>,
        cell: ({ row }) =>
          isAdmin ? (
            <Button variant="ghost" size="sm" onClick={() => setRemoving(row.original)} aria-label={`${t.remove} ${row.original.value_e164 ?? ""}`}>
              <Trash2 aria-hidden />
              {t.remove}
            </Button>
          ) : null,
      },
    ],
    [isAdmin],
  );
  const table = useReactTable({ data: list.data?.items ?? [], columns, getCoreRowModel: getCoreRowModel(), manualPagination: true });

  return (
    <div className="flex flex-col gap-4" data-testid="settings-blocklist">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-section font-semibold">{t.title}</h2>
          <p className="text-sm text-muted-foreground">{t.description}</p>
        </div>
        <Button onClick={() => setAdding(true)}>
          <Plus aria-hidden />
          {t.add}
        </Button>
      </div>
      <DataTableShell
        table={table}
        label={t.table}
        isLoading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        empty={<EmptyState compact icon={Ban} title={t.empty} description={t.emptyHint} className="border-0" />}
        toolbar={
          <>
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
                placeholder={t.search}
                aria-label={t.search}
                className="ps-8"
                data-page-search
              />
            </div>
            <SimpleSelect
              className="w-44"
              label={t.source}
              value={source}
              noneLabel={t.allSources}
              onChange={(v) => {
                setSource(v);
                setPage(1);
              }}
              options={Object.entries(t.sources).map(([value, label]) => ({ value, label }))}
            />
          </>
        }
      />
      {list.data && list.data.total > PAGE_SIZE ? <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPageChange={setPage} /> : null}
      <AddDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t.removeTitle(removing?.value_e164 ?? "")}
        description={t.removeBody}
        confirmLabel={t.remove}
        variant="danger"
        onConfirm={() => (removing ? remove.mutateAsync(removing.id) : undefined)}
      />
    </div>
  );
}
