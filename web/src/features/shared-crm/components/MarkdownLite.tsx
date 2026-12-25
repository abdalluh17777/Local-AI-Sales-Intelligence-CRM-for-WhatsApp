import { Fragment, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Inline markdown: **bold**, *italic*, `code`, [text](url). Everything else is plain text (no HTML injection). */
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (tok.startsWith("**")) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`"))
      out.push(
        <code key={key} className="rounded-xs bg-surface-2 px-1 font-mono text-[0.9em]" dir="ltr">
          {tok.slice(1, -1)}
        </code>,
      );
    else if (tok.startsWith("[")) {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      const href = mm?.[2] ?? "";
      const safe = /^(https?:|mailto:|\/)/i.test(href);
      out.push(
        safe ? (
          <a
            key={key}
            href={href}
            target={href.startsWith("/") ? undefined : "_blank"}
            rel="noreferrer"
            className="text-brand underline-offset-2 hover:underline"
          >
            {mm?.[1]}
          </a>
        ) : (
          <Fragment key={key}>{mm?.[1]}</Fragment>
        ),
      );
    } else out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Markdown-lite renderer for AI digests and memory notes: headings (#, ##, ###), bullet and numbered lists,
 * paragraphs, inline bold/italic/code/links. Text keeps its own direction (dir="auto").
 */
export function MarkdownLite({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  const acc: { list: { ordered: boolean; items: string[] } | null } = { list: null };
  let para: string[] = [];

  const flushPara = () => {
    if (para.length) {
      const k = `p${blocks.length}`;
      blocks.push(
        <p key={k} dir="auto" className="leading-[1.7]">
          {inline(para.join(" "), k)}
        </p>,
      );
      para = [];
    }
  };
  const flushList = () => {
    const list = acc.list;
    if (list) {
      const k = `l${blocks.length}`;
      const items = list.items.map((it, i) => (
        <li key={i} dir="auto">
          {inline(it, `${k}-${i}`)}
        </li>
      ));
      blocks.push(
        list.ordered ? (
          <ol key={k} className="list-decimal space-y-1 ps-5">
            {items}
          </ol>
        ) : (
          <ul key={k} className="list-disc space-y-1 ps-5">
            {items}
          </ul>
        ),
      );
      acc.list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const num = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (h) {
      flushPara();
      flushList();
      const k = `h${blocks.length}`;
      const level = (h[1] ?? "#").length;
      blocks.push(
        <p key={k} dir="auto" className={cn("font-semibold", level === 1 ? "text-title" : "text-body")}>
          {inline(h[2] ?? "", k)}
        </p>,
      );
    } else if (bullet || num) {
      flushPara();
      const ordered = Boolean(num);
      if (!acc.list || acc.list.ordered !== ordered) {
        flushList();
        acc.list = { ordered, items: [] };
      }
      acc.list.items.push(((bullet ?? num)?.[1] ?? "").trim());
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className={cn("flex flex-col gap-2 text-sm", className)}>{blocks}</div>;
}
