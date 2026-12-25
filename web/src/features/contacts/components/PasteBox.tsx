// Paste box of the quick-add drawer (DESIGN 4.4): pasted text → POST /api/ai/extract-contacts → candidates with
// checkboxes and confidence chips → creates the chosen contacts with their channels. When the AI endpoint is
// unavailable (404/503) it says so and the manual form below takes over.

import { ClipboardPaste, Sparkles, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Ltr } from "@/components/Ltr";
import { StatusChip } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCreateContact, useExtractContacts, type ExtractedContact } from "@/features/contacts/api";
import { contactsText } from "@/features/contacts/i18n";
import { isUnavailable } from "@/features/shared-crm/api";
import { errorMessage, isApiError } from "@/lib/api/client";
import { formatNumber } from "@/lib/format";

const t = contactsText.paste;

function confidenceTone(c: number) {
  return c >= 0.75 ? "ok" : c >= 0.5 ? "warn" : "bad";
}

export function PasteBox({
  companyId,
  onCreated,
  onUnavailable,
}: {
  companyId: string | null;
  onCreated: (n: number) => void;
  onUnavailable: () => void;
}) {
  const extract = useExtractContacts();
  const create = useCreateContact();
  const [text, setText] = useState("");
  const [candidates, setCandidates] = useState<ExtractedContact[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function run() {
    setNotice(null);
    setCandidates(null);
    extract.mutate(
      { text, company_id: companyId },
      {
        onSuccess: (list) => {
          setCandidates(list);
          setPicked(new Set(list.map((_, i) => i)));
        },
        onError: (err) => {
          if (isUnavailable(err) || (isApiError(err) && err.status >= 500)) {
            setNotice(t.unavailable);
            onUnavailable();
          } else setNotice(errorMessage(err));
        },
      },
    );
  }

  function addSelected() {
    if (!candidates) return;
    const chosen = candidates.filter((_, i) => picked.has(i));
    setBusy(true);
    Promise.all(
      chosen.map((c) =>
        create.mutateAsync({
          full_name: c.name || c.phones[0] || c.emails[0] || "—",
          role: c.role ?? null,
          company_id: companyId,
          channels: [
            ...c.phones.map((p) => ({ value_raw: p, source: "ai_extract", confidence: c.confidence })),
            ...c.emails.map((e) => ({
              value_raw: e,
              kind: "email" as const,
              source: "ai_extract",
              confidence: c.confidence,
            })),
          ],
        }),
      ),
    )
      .then((res) => {
        toast.success(t.added(res.length));
        setCandidates(null);
        setText("");
        onCreated(res.length);
      })
      .catch((err: unknown) => setNotice(errorMessage(err)))
      .finally(() => setBusy(false));
  }

  return (
    <section
      aria-label={t.title}
      className="flex flex-col gap-2 rounded-xl border border-brand/30 bg-brand-soft p-3"
      data-testid="paste-box"
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <ClipboardPaste className="size-4 text-brand" aria-hidden />
        {t.title}
      </h3>
      <p className="text-meta text-muted-foreground">{t.hint}</p>
      <Label htmlFor="paste-text" className="sr-only">
        {t.label}
      </Label>
      <Textarea
        id="paste-text"
        aria-label={t.label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t.placeholder}
        rows={3}
        className="bg-card bidi-auto"
      />
      <div className="flex justify-end">
        <Button type="button" variant="secondary" size="sm" onClick={run} disabled={!text.trim() || extract.isPending}>
          <Sparkles aria-hidden />
          {extract.isPending ? t.extracting : t.extract}
        </Button>
      </div>
      {notice ? (
        <p role="status" className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn" data-testid="paste-notice">
          {notice}
        </p>
      ) : null}
      {candidates ? (
        candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.none}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-meta font-semibold text-muted-foreground">{t.candidates}</p>
            <ul className="flex flex-col gap-2">
              {candidates.map((c, i) => (
                <li
                  key={i}
                  className="flex items-start gap-2 rounded-lg border bg-card p-2"
                  data-testid="paste-candidate"
                >
                  <Checkbox
                    checked={picked.has(i)}
                    onCheckedChange={(v) =>
                      setPicked((old) => {
                        const next = new Set(old);
                        if (v === true) next.add(i);
                        else next.delete(i);
                        return next;
                      })
                    }
                    aria-label={t.pick(c.name)}
                    className="mt-1"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium" dir="auto">
                      {c.name || "—"}
                      {c.role ? <span className="font-normal text-muted-foreground">{c.role}</span> : null}
                      <StatusChip
                        tone={confidenceTone(c.confidence)}
                        label={t
                          .confidence(Math.round(c.confidence * 100))
                          .replace(/\d+/, (d) => formatNumber(Number(d)))}
                      />
                    </p>
                    <p className="flex flex-wrap gap-x-3 text-meta text-muted-foreground">
                      {(c.phones_e164?.length ? c.phones_e164 : c.phones).map((p) => (
                        <Ltr key={p} className="tabular">
                          {p}
                        </Ltr>
                      ))}
                      {c.emails.map((e) => (
                        <Ltr key={e}>{e}</Ltr>
                      ))}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button type="button" size="sm" onClick={addSelected} disabled={!picked.size || busy}>
                <UserPlus aria-hidden />
                {t.addSelected(picked.size)}
              </Button>
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}
