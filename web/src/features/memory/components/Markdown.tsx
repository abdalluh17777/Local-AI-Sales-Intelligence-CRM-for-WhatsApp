import { useMemo } from "react";

import { parseMarkdown, type Inline } from "@/features/memory/model";
import { cn } from "@/lib/utils";

function Spans({ content }: { content: Inline[] }) {
  return (
    <>
      {content.map((c, i) =>
        c.code ? (
          <code key={i} className="rounded-xs bg-surface-2 px-1 font-mono text-[0.9em]" dir="auto">
            {c.text}
          </code>
        ) : c.bold ? (
          <strong key={i} className="font-semibold">
            {c.text}
          </strong>
        ) : (
          <span key={i}>{c.text}</span>
        ),
      )}
    </>
  );
}

const HEADING = ["text-section font-semibold", "text-title font-semibold", "text-body font-semibold", "text-sm font-semibold"];

/** Safe Markdown preview: text only (React escapes it), no HTML from the document is ever rendered. */
export function Markdown({ source, className }: { source: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div className={cn("flex flex-col gap-3 leading-[1.7]", className)} dir="auto" data-testid="md-preview">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading": {
            const cls = HEADING[Math.min(b.level, 4) - 1];
            if (b.level <= 1)
              return (
                <h2 key={i} className={cls} dir="auto">
                  <Spans content={b.content} />
                </h2>
              );
            if (b.level === 2)
              return (
                <h3 key={i} className={cls} dir="auto">
                  <Spans content={b.content} />
                </h3>
              );
            return (
              <h4 key={i} className={cls} dir="auto">
                <Spans content={b.content} />
              </h4>
            );
          }
          case "list":
            return b.ordered ? (
              <ol key={i} className="flex list-decimal flex-col gap-1 ps-6">
                {b.items.map((it, j) => (
                  <li key={j} dir="auto">
                    <Spans content={it} />
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={i} className="flex list-disc flex-col gap-1 ps-6">
                {b.items.map((it, j) => (
                  <li key={j} dir="auto">
                    <Spans content={it} />
                  </li>
                ))}
              </ul>
            );
          case "quote":
            return (
              <blockquote key={i} className="border-s-2 ps-3 text-muted-foreground" dir="auto">
                <Spans content={b.content} />
              </blockquote>
            );
          case "rule":
            return <hr key={i} className="border-border" />;
          default:
            return (
              <p key={i} dir="auto">
                <Spans content={b.content} />
              </p>
            );
        }
      })}
    </div>
  );
}
