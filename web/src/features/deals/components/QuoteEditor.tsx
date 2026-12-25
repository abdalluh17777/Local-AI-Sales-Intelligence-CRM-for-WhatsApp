// Quote editor dialog: lines (description, qty, unit price; add/remove; the first line comes from the deal's plan),
// VAT 15 % on/off, "prices include VAT", validity days and notes, with subtotal / VAT / total computed live the same
// way the API does. Creates (POST /api/quotes) or edits a draft (PATCH /api/quotes/{id}).

import { Plus, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useCreateQuote, useProducts, useUpdateQuote } from "@/features/deals/api";
import { defaultQuoteLine, parseAmount, quoteTotals, round2 } from "@/features/deals/helpers";
import { dl } from "@/features/deals/i18n";
import { Field, MoneySar } from "@/features/shared-crm/components/bits";
import { crm } from "@/features/shared-crm/i18n";
import type { Deal, Product, Quote } from "@/features/shared-crm/types";
import { errorMessage } from "@/lib/api/client";

const VAT_RATE = 0.15;

interface DraftItem {
  key: number;
  description: string;
  qty: string;
  unit: string;
}

function initialItems(deal: Deal, quote: Quote | null, products: readonly Product[] | undefined): DraftItem[] {
  if (quote?.items.length) {
    return quote.items.map((it, i) => ({
      key: i,
      description: it.description,
      qty: String(it.qty ?? 1),
      unit: String(it.unit_price_sar),
    }));
  }
  const line = defaultQuoteLine(deal, products);
  return [{ key: 0, description: line.description, qty: "1", unit: line.unit === null ? "" : String(line.unit) }];
}

function QuoteForm({ deal, quote, onDone, onCancel }: { deal: Deal; quote: Quote | null; onDone: (q: Quote) => void; onCancel: () => void }) {
  const products = useProducts();
  const create = useCreateQuote();
  const update = useUpdateQuote();
  const [items, setItems] = useState<DraftItem[]>(() => initialItems(deal, quote, products.data));
  const [vat, setVat] = useState(quote ? quote.totals.vat_rate > 0 : true);
  const [inclusive, setInclusive] = useState(quote?.totals.prices_include_vat ?? false);
  const [validDays, setValidDays] = useState(String(quote?.valid_days ?? 30));
  const [notes, setNotes] = useState(quote?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || update.isPending;
  const vatId = useId();
  const inclusiveId = useId();

  const lines = items.map((it) => ({ qty: parseAmount(it.qty) ?? 0, unit: parseAmount(it.unit) ?? 0 }));
  const totals = quoteTotals(lines, vat ? VAT_RATE : 0, inclusive);

  function patchItem(key: number, patch: Partial<DraftItem>) {
    setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  }

  function addItem() {
    setItems((xs) => [...xs, { key: Math.max(-1, ...xs.map((x) => x.key)) + 1, description: "", qty: "1", unit: "" }]);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (items.length === 0) {
      setError(dl.editor.needItem);
      return;
    }
    const out: { description: string; qty: number; unit_price_sar: number }[] = [];
    for (const it of items) {
      const qty = parseAmount(it.qty);
      const unit = parseAmount(it.unit);
      if (!it.description.trim() || qty === null || qty <= 0 || unit === null || unit < 0) {
        setError(dl.editor.itemsInvalid);
        return;
      }
      out.push({ description: it.description.trim(), qty, unit_price_sar: unit });
    }
    const days = Number(validDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setError(dl.editor.invalidValidDays);
      return;
    }
    setError(null);
    const common = {
      items: out,
      vat_rate: vat ? VAT_RATE : 0,
      prices_include_vat: inclusive,
      valid_days: days,
      notes: notes.trim() || null,
    };
    const request = quote ? update.mutateAsync({ id: quote.id, ...common }) : create.mutateAsync({ deal_id: deal.id, ...common });
    request
      .then((q) => {
        toast.success(quote ? dl.quotes.updated(q.number) : dl.quotes.created(q.number));
        onDone(q);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{quote ? dl.editor.editTitle(quote.number) : dl.editor.newTitle}</DialogTitle>
        <DialogDescription>{dl.editor.description}</DialogDescription>
      </DialogHeader>

      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">{dl.editor.items}</legend>
        <div className="relative overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-surface-2 text-meta text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-2 text-start font-semibold">{dl.editor.itemDescription}</th>
                <th scope="col" className="w-20 px-2 py-2 text-start font-semibold">{dl.editor.qty}</th>
                <th scope="col" className="w-36 px-2 py-2 text-start font-semibold">{dl.editor.unitPrice}</th>
                <th scope="col" className="w-32 px-2 py-2 text-start font-semibold">{dl.editor.lineTotal}</th>
                <th scope="col" className="w-10 px-2 py-2">
                  <span className="sr-only">{crm.common.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, i) => {
                const n = i + 1;
                const line = lines[i] ?? { qty: 0, unit: 0 };
                return (
                  <tr key={it.key} className="border-t align-top" data-testid="quote-item">
                    <td className="p-2">
                      <Input
                        value={it.description}
                        onChange={(e) => patchItem(it.key, { description: e.target.value })}
                        aria-label={dl.editor.itemDescriptionOf(n)}
                        maxLength={500}
                        className="bidi-auto"
                        dir="auto"
                      />
                    </td>
                    <td className="p-2">
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        dir="ltr"
                        className="tabular text-end"
                        value={it.qty}
                        onChange={(e) => patchItem(it.key, { qty: e.target.value })}
                        aria-label={dl.editor.qtyOf(n)}
                      />
                    </td>
                    <td className="p-2">
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        dir="ltr"
                        className="tabular text-end"
                        value={it.unit}
                        onChange={(e) => patchItem(it.key, { unit: e.target.value })}
                        aria-label={dl.editor.unitPriceOf(n)}
                      />
                    </td>
                    <td className="p-2 pt-4">
                      <MoneySar value={round2(line.qty * line.unit)} />
                    </td>
                    <td className="p-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={dl.editor.removeItem(n)}
                        onClick={() => setItems((xs) => xs.filter((x) => x.key !== it.key))}
                        disabled={items.length === 1}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={addItem}>
          <Plus aria-hidden />
          {dl.editor.addItem}
        </Button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Switch id={vatId} checked={vat} onCheckedChange={setVat} />
            <Label htmlFor={vatId}>{dl.editor.vat}</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id={inclusiveId} checked={inclusive} onCheckedChange={setInclusive} disabled={!vat} />
            <Label htmlFor={inclusiveId}>{dl.editor.inclusive}</Label>
          </div>
          <Field label={dl.editor.validDays} className="max-w-40">
            {(id) => (
              <Input
                id={id}
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                step={1}
                dir="ltr"
                className="tabular text-end"
                value={validDays}
                onChange={(e) => setValidDays(e.target.value)}
              />
            )}
          </Field>
          <Field label={dl.editor.notes}>
            {(id) => (
              <Textarea
                id={id}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={dl.editor.notesPlaceholder}
                maxLength={5000}
                rows={2}
                className="bidi-auto"
                dir="auto"
              />
            )}
          </Field>
        </div>
        <dl className="flex min-w-56 flex-col gap-1.5 self-start rounded-lg border bg-surface-2 p-3 text-sm" data-testid="quote-totals" aria-live="polite">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{dl.editor.subtotal}</dt>
            <dd data-testid="quote-subtotal">
              <MoneySar value={totals.subtotal} />
            </dd>
          </div>
          {inclusive && vat ? (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{dl.editor.net}</dt>
              <dd>
                <MoneySar value={totals.net} />
              </dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{vat ? dl.editor.vatAmount : dl.editor.noVat}</dt>
            <dd data-testid="quote-vat">
              <MoneySar value={totals.vat} />
            </dd>
          </div>
          <div className="mt-1 flex justify-between gap-4 border-t pt-2 font-semibold">
            <dt>{dl.editor.total}</dt>
            <dd data-testid="quote-total">
              <MoneySar value={totals.total} />
            </dd>
          </div>
        </dl>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          {crm.common.cancel}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? crm.common.saving : quote ? dl.editor.save : dl.editor.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** New quote (quote = null) or edit of a draft. */
export function QuoteEditorDialog({
  open,
  onOpenChange,
  deal,
  quote,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deal: Deal;
  quote: Quote | null;
  onSaved: (quote: Quote) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <QuoteForm
          deal={deal}
          quote={quote}
          onCancel={() => onOpenChange(false)}
          onDone={(q) => {
            onOpenChange(false);
            onSaved(q);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
