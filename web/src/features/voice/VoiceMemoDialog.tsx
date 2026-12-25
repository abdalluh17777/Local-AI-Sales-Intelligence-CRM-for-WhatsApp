import { Check, Copy, FileAudio, Loader2, Mic, MicOff, RotateCcw, Square, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";

import { Phone } from "@/components/PhoneText";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCompanyContacts } from "@/features/shared-wa/api";
import { AiCard } from "@/features/shared-wa/components/AiCard";
import { Field, SimpleSelect } from "@/features/shared-wa/components/form";
import { isApiError, errorMessage } from "@/lib/api/client";
import { cn } from "@/lib/utils";

import { useAcceptMemo, useLogVoiceActivity, useRejectMemo, useVoiceMemo, type VoiceMemoResult } from "./api";
import { tv } from "./i18n";

const MAX_BYTES = 25 * 1024 * 1024;

export interface VoiceMemoTarget {
  companyId: string;
  contactId?: string | null;
  dealId?: string | null;
}

interface Recorded {
  blob: Blob;
  name: string;
  url: string;
}

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]) if (MediaRecorder.isTypeSupported(m)) return m;
  return undefined;
}

/** Microphone recording (MediaRecorder, webm/opus) with an elapsed timer; the stream is released on stop/unmount. */
function useRecorder(onDone: (r: Recorded) => void) {
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const release = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => () => {
    if (recorder.current?.state === "recording") recorder.current.stop();
    release();
  }, []);

  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(tv.micUnsupported);
      return;
    }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError(tv.micDenied);
      return;
    }
    const mimeType = pickMime();
    const rec = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    chunks.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      release();
      setRecording(false);
      const type = (rec.mimeType || "audio/webm").split(";")[0] ?? "audio/webm";
      const blob = new Blob(chunks.current, { type });
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      onDone({ blob, name: `memo-${stamp}.${type.includes("ogg") ? "ogg" : "webm"}`, url: URL.createObjectURL(blob) });
    };
    recorder.current = rec;
    rec.start(250);
    setElapsed(0);
    setRecording(true);
    const started = Date.now();
    timer.current = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 500);
  };
  const stop = () => {
    if (recorder.current?.state === "recording") recorder.current.stop();
  };
  return { recording, elapsed, error, start, stop, setError };
}

function NoteCard({
  result,
  onLog,
  onDismiss,
  busy,
}: {
  result: VoiceMemoResult;
  onLog: () => void;
  onDismiss: () => void;
  busy: boolean;
}) {
  const note = result.note;
  return (
    <AiCard
      title={tv.note}
      testId="voice-note"
      actions={
        <>
          <Button size="sm" onClick={onLog} disabled={busy} data-testid="voice-log">
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
            {busy ? tv.logging : tv.logActivity}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDismiss} disabled={busy} data-testid="voice-dismiss">
            <X aria-hidden />
            {tv.dismiss}
          </Button>
        </>
      }
    >
      {note ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          {note.outcome ? (
            <>
              <dt className="text-muted-foreground">{tv.outcome}</dt>
              <dd dir="auto" data-testid="voice-outcome">
                {tv.outcomes[note.outcome] ?? note.outcome}
              </dd>
            </>
          ) : null}
          {note.nextAction ? (
            <>
              <dt className="text-muted-foreground">{tv.nextAction}</dt>
              <dd dir="auto" data-testid="voice-next">
                {note.nextAction}
              </dd>
            </>
          ) : null}
          {note.summary ? (
            <>
              <dt className="text-muted-foreground">{tv.summary}</dt>
              <dd dir="auto">{note.summary}</dd>
            </>
          ) : null}
          {note.contacts.length ? (
            <>
              <dt className="text-muted-foreground">{tv.contacts}</dt>
              <dd>
                <ul className="flex flex-col gap-0.5">
                  {note.contacts.map((c, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-x-2">
                      <span dir="auto" className="font-medium">
                        {c.name ?? "—"}
                      </span>
                      {c.role ? <span className="text-muted-foreground" dir="auto">{c.role}</span> : null}
                      {c.phone ? <Phone value={c.phone} /> : null}
                      {c.email ? <bdi dir="ltr">{c.email}</bdi> : null}
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="text-muted-foreground">{tv.noNote}</p>
      )}
    </AiCard>
  );
}

/**
 * «ملاحظة صوتية»: record with the microphone or upload a file → POST /api/voice/memo → transcript and the
 * structured call note → «تسجيل كنشاط» accepts the suggestion (nothing is saved before that) or «تجاهل».
 */
export function VoiceMemoDialog({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: VoiceMemoTarget }) {
  const memo = useVoiceMemo();
  const accept = useAcceptMemo();
  const reject = useRejectMemo();
  const logDirect = useLogVoiceActivity();
  const contacts = useCompanyContacts(open ? target.companyId : null);
  const [audio, setAudio] = useState<Recorded | null>(null);
  const [contactId, setContactId] = useState<string | null>(target.contactId ?? null);
  const recorder = useRecorder((r) => setAudio(r));
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (audio) URL.revokeObjectURL(audio.url);
  }, [audio]);

  const reset = () => {
    recorder.stop();
    setAudio(null);
    memo.reset();
    recorder.setError(null);
  };
  const close = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) return recorder.setError(tv.tooLarge);
    if (file.type && !file.type.startsWith("audio/") && !file.type.startsWith("video/webm")) return recorder.setError(tv.notAudio);
    recorder.setError(null);
    memo.reset();
    setAudio({ blob: file, name: file.name, url: URL.createObjectURL(file) });
  };

  const process = () => {
    if (!audio) return;
    memo.mutate({ audio: audio.blob, filename: audio.name, company_id: target.companyId, contact_id: contactId, deal_id: target.dealId ?? null });
  };

  const result = memo.data;
  const unavailable = memo.isError && isApiError(memo.error) && (memo.error.status === 503 || memo.error.status === 404 || memo.error.code === "voice_unavailable");

  const logActivity = () => {
    if (!result) return;
    const done = () => {
      toast.success(tv.logged);
      close(false);
    };
    if (result.suggestion) {
      accept.mutate({ id: result.suggestion.id }, { onSuccess: done, onError: (err) => toast.error(errorMessage(err)) });
    } else {
      logDirect.mutate(
        { result, companyId: target.companyId, contactId, dealId: target.dealId ?? null },
        { onSuccess: done, onError: (err) => toast.error(errorMessage(err)) },
      );
    }
  };
  const dismiss = () => {
    if (result?.suggestion) reject.mutate(result.suggestion.id);
    toast(tv.dismissed);
    close(false);
  };
  const copy = () => {
    if (!result?.transcript) return;
    void navigator.clipboard
      .writeText(result.transcript)
      .then(() => toast.success(tv.copied))
      .catch(() => undefined);
  };

  const contactOptions = (contacts.data ?? []).map((c) => ({ value: c.id, label: c.full_name }));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" data-testid="voice-dialog">
        <DialogHeader>
          <DialogTitle>{tv.title}</DialogTitle>
          <DialogDescription>{tv.description}</DialogDescription>
        </DialogHeader>

        {!result ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {recorder.recording ? (
                <Button type="button" variant="destructive" onClick={recorder.stop} data-testid="voice-stop">
                  <Square aria-hidden />
                  {tv.stop}
                </Button>
              ) : (
                <Button type="button" variant="outline" onClick={() => void recorder.start()} disabled={memo.isPending} data-testid="voice-record">
                  <Mic aria-hidden />
                  {audio ? tv.rerecord : tv.record}
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} disabled={recorder.recording || memo.isPending}>
                <Upload aria-hidden />
                {tv.upload}
              </Button>
              <input ref={fileRef} type="file" accept="audio/*,video/webm" className="sr-only" onChange={onFile} data-testid="voice-file" aria-label={tv.upload} />
              {recorder.recording ? (
                <span role="status" className="inline-flex items-center gap-1.5 text-sm text-bad">
                  <span className="size-2 animate-pulse rounded-full bg-bad motion-reduce:animate-none" aria-hidden />
                  {tv.recording} <span className="tabular">{tv.duration(recorder.elapsed)}</span>
                </span>
              ) : null}
            </div>
            <p className="text-meta text-muted-foreground">{tv.uploadHint}</p>
            {recorder.error ? (
              <p role="alert" className="flex items-start gap-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-foreground">
                <MicOff className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                {recorder.error}
              </p>
            ) : null}
            {audio ? (
              <div className="flex flex-col gap-2 rounded-lg border bg-surface-2 p-3" data-testid="voice-ready">
                <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                  <FileAudio className="size-4 text-muted-foreground" aria-hidden />
                  <bdi dir="auto">{tv.ready(audio.name)}</bdi>
                </span>
                <audio controls src={audio.url} className="w-full" aria-label={audio.name} />
              </div>
            ) : null}
            {contactOptions.length ? (
              <Field label={tv.contact}>
                {(id) => <SimpleSelect id={id} value={contactId} onChange={setContactId} noneLabel={tv.contactAny} options={contactOptions} />}
              </Field>
            ) : null}
            {unavailable ? (
              <div role="status" className="rounded-xl border border-dashed bg-surface-2 p-3 text-sm" data-testid="voice-unavailable">
                <p className="font-semibold">{tv.unavailableTitle}</p>
                <p className="text-muted-foreground">{errorMessage(memo.error)}</p>
                <p className="mt-1 text-meta text-muted-foreground">{tv.unavailableHint}</p>
              </div>
            ) : memo.isError ? (
              <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
                {errorMessage(memo.error)}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {audio ? (
                <Button type="button" variant="ghost" onClick={reset} disabled={memo.isPending}>
                  <RotateCcw aria-hidden />
                  {tv.rerecord}
                </Button>
              ) : null}
              <Button type="button" onClick={process} disabled={!audio || memo.isPending || recorder.recording} data-testid="voice-process">
                {memo.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <FileAudio aria-hidden />}
                {memo.isPending ? tv.processing : tv.process}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-1.5" aria-label={tv.transcript}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{tv.transcript}</h3>
                <Button type="button" size="xs" variant="ghost" onClick={copy} disabled={!result.transcript}>
                  <Copy aria-hidden />
                  {tv.copy}
                </Button>
              </div>
              <p className={cn("max-h-48 overflow-y-auto rounded-lg border bg-surface-2 p-3 text-sm leading-relaxed whitespace-pre-wrap")} dir="auto" data-testid="voice-transcript">
                {result.transcript || "—"}
              </p>
            </section>
            <NoteCard result={result} onLog={logActivity} onDismiss={dismiss} busy={accept.isPending || logDirect.isPending} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
