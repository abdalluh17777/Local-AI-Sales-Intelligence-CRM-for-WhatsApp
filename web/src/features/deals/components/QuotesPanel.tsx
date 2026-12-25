// «عروض الأسعار» of a deal: list (number, date, total, status chip), status change menu, edit of drafts, the
// editor dialog, the HTML preview (fetched with the session cookie, shown in a sandboxed iframe through srcdoc)
// and PDF generation with a download link (503 `pdf_unavailable` → its Arabic message inline).

import { Clock, Download, Eye, FilePlus2, FileText, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/EmptyState";
import { ErrorState } from "@/components/ErrorState";
import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useQuoteHtml, useQuotePdf, useQuotes, useQuoteStatus } from "@/features/deals/api";
import { QuoteStatusChip, QuoteStatusIcon } from "@/features/deals/components/DealBits";
import { QuoteEditorDialog } from "@/features/deals/components/QuoteEditor";
import { QUOTE_STATUSES } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { MoneySar, Panel } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Deal, Quote, QuoteStatus } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";
import { formatDate } from "@/lib/format";
import { useDelayedFlag } from "@/lib/hooks";

const pdfUrl = (attachmentId: string) => `/api/attachments/${encodeURIComponent(attachmentId)}/download`;

interface PdfProps {
  quote: Quote;
  attachmentId: string | null;
  generating: boolean;
  onGenerate: (quote: Quote) => void;
}

function PdfAction({ quote, attachmentId, generating, onGenerate }: PdfProps) {
  if (attachmentId) {
    return (
      <Button asChild variant="outline" size="sm">
        <a href={pdfUrl(attachmentId)} download aria-label={dl.quotes.downloadPdfOf(quote.number)}>
          <Download aria-hidden />
          {dl.quotes.downloadPdf}
        </a>
      </Button>
    );
  }
  return (
    <Button variant="outline" size="sm" onClick={() => onGenerate(quote)} disabled={generating} aria-label={dl.quotes.generatePdfOf(quote.number)}>
      <FileText aria-hidden />
      {generating ? dl.quotes.generating : dl.quotes.generatePdf}
    </Button>
  );
}

function StatusMenu({ quote, onChange }: { quote: Quote; onChange: (quote: Quote, status: QuoteStatus) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={dl.quotes.changeStatusOf(quote.number)}>
          {dl.quotes.changeStatus}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>{dl.quotes.changeStatus}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={quote.status}
          onValueChange={(v) => {
            const next = QUOTE_STATUSES.find((s) => s === v);
            if (next && next !== quote.status) onChange(quote, next);
          }}
        >
          {QUOTE_STATUSES.map((s) => (
            <DropdownMenuRadioItem key={s} value={s}>
              <QuoteStatusIcon status={s} />
              {crm.quoteStatus[s] ?? s}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PreviewDialog({
  quote,
  onClose,
  pdf,
  pdfError,
}: {
  quote: Quote | null;
  onClose: () => void;
  pdf: Omit<PdfProps, "quote">;
  pdfError: string | null;
}) {
  const html = useQuoteHtml(quote?.id ?? null, quote?.updated_at ?? "");
  return (
    <Dialog open={Boolean(quote)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-4xl">
        {quote ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {dl.quotes.previewTitle("")}
                <Ltr>{quote.number}</Ltr>
              </DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-2">
                <QuoteStatusChip status={quote.status} />
                <span>
                  {dl.quotes.total}: <MoneySar value={quote.totals.total_sar} />
                </span>
                <span>· {dl.quotes.validUntil(formatDate(quote.valid_until))}</span>
              </DialogDescription>
            </DialogHeader>
            {html.isPending ? (
              <Skeleton className="h-[60vh] w-full" />
            ) : html.isError ? (
              <ErrorState title={dl.quotes.previewFailed} error={html.error} onRetry={() => void html.refetch()} />
            ) : (
              <iframe sandbox="" srcDoc={html.data} title={dl.quotes.iframeTitle} className="h-[60vh] w-full rounded-md border bg-white" />
            )}
            {pdfError ? (
              <p role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
                {pdfError}
              </p>
            ) : null}
            <DialogFooter>
              <PdfAction quote={quote} {...pdf} />
              <Button variant="outline" onClick={onClose}>
                {crm.common.close}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function QuotesPanel({ deal }: { deal: Deal }) {
  const quotes = useQuotes(deal.id);
  const setStatus = useQuoteStatus();
  const pdf = useQuotePdf();
  const showSkeleton = useDelayedFlag(quotes.isPending);
  const [editor, setEditor] = useState<{ open: boolean; quote: Quote | null }>({ open: false, quote: null });
  const [previewing, setPreviewing] = useState<Quote | null>(null);
  const [pdfs, setPdfs] = useState<Record<string, string>>({});
  const [pdfError, setPdfError] = useState<{ id: string; message: string } | null>(null);

  const items = quotes.data ?? [];
  // The list copy is fresher (status changes); the saved copy covers the moment before the list refetches.
  const preview = previewing ? (items.find((q) => q.id === previewing.id) ?? previewing) : null;
  const attachmentOf = (q: Quote) => pdfs[q.id] ?? q.pdf_attachment_id ?? null;
  const generatingFor = pdf.isPending ? pdf.variables : null;

  function generate(q: Quote) {
    setPdfError(null);
    pdf.mutate(q.id, {
      onSuccess: (att) => {
        setPdfs((x) => ({ ...x, [q.id]: att.id }));
        toast.success(dl.quotes.pdfReady);
      },
      onError: (err) => setPdfError({ id: q.id, message: errorMessage(err) }),
    });
  }

  function changeStatus(q: Quote, status: QuoteStatus) {
    setStatus.mutate({ id: q.id, status }, { onSuccess: () => toast.success(dl.quotes.statusChanged(crm.quoteStatus[status] ?? status)) });
  }

  const openNew = () => setEditor({ open: true, quote: null });

  let body;
  if (quotes.isPending) {
    body = showSkeleton ? (
      <div className="flex flex-col gap-2" aria-hidden>
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
    ) : (
      <div className="h-14" />
    );
  } else if (quotes.isError) {
    body = <ErrorState error={quotes.error} onRetry={() => void quotes.refetch()} />;
  } else if (items.length === 0) {
    body = (
      <EmptyState
        compact
        icon={FilePlus2}
        title={dl.quotes.empty}
        description={dl.quotes.emptyHint}
        action={
          <Button onClick={openNew}>
            <Plus aria-hidden />
            {dl.quotes.new}
          </Button>
        }
      />
    );
  } else {
    body = (
      <ul className="flex flex-col divide-y" aria-label={dl.quotes.listLabel}>
        {items.map((q) => (
          <li key={q.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0" data-testid="quote-row">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <Ltr className="font-semibold tabular">{q.number}</Ltr>
                <QuoteStatusChip status={q.status} />
                {q.is_expired && q.status !== "expired" ? <StatusChip tone="warn" icon={Clock} label={dl.quotes.expired} /> : null}
              </div>
              <div className="text-meta text-muted-foreground">
                <time dateTime={q.issued_on} className="tabular">
                  {formatDate(q.issued_on)}
                </time>
                <span> · {dl.quotes.validUntil(formatDate(q.valid_until))}</span>
              </div>
            </div>
            <div className="flex flex-col items-end">
              <span className="text-meta text-muted-foreground">{dl.quotes.total}</span>
              <MoneySar value={q.totals.total_sar} className="font-semibold" />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button variant="outline" size="sm" onClick={() => setPreviewing(q)} aria-label={dl.quotes.previewOf(q.number)}>
                <Eye aria-hidden />
                {dl.quotes.preview}
              </Button>
              <PdfAction quote={q} attachmentId={attachmentOf(q)} generating={generatingFor === q.id} onGenerate={generate} />
              {q.status === "draft" ? (
                <Button variant="ghost" size="icon-sm" onClick={() => setEditor({ open: true, quote: q })} aria-label={dl.quotes.editOf(q.number)} title={dl.quotes.edit}>
                  <Pencil aria-hidden />
                </Button>
              ) : null}
              <StatusMenu quote={q} onChange={changeStatus} />
            </div>
            {pdfError?.id === q.id && !preview ? (
              <p role="alert" className="w-full rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
                {pdfError.message}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Panel
      testId="quotes-panel"
      title={dl.quotes.title}
      actions={
        items.length ? (
          <Button size="sm" onClick={openNew}>
            <Plus aria-hidden />
            {dl.quotes.new}
          </Button>
        ) : null
      }
    >
      {body}
      <QuoteEditorDialog
        open={editor.open}
        onOpenChange={(o) => setEditor((x) => ({ ...x, open: o }))}
        deal={deal}
        quote={editor.quote}
        onSaved={(q) => setPreviewing(q)}
      />
      <PreviewDialog
        quote={preview}
        onClose={() => setPreviewing(null)}
        pdf={{ attachmentId: preview ? attachmentOf(preview) : null, generating: Boolean(preview && generatingFor === preview.id), onGenerate: generate }}
        pdfError={preview && pdfError?.id === preview.id ? pdfError.message : null}
      />
    </Panel>
  );
}
