import { X } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";

interface TagInputProps {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  /** Accessible label of the text box. */
  label: string;
  removeLabel: (tag: string) => string;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Commas separate entries (default). Off for phrases that may contain a comma: only Enter (or a new line) adds. */
  splitOnComma?: boolean;
}

/** Chips plus a text box: Enter or comma adds, Backspace on an empty box removes the last chip. */
export function TagInput({ value, onChange, placeholder, label, removeLabel, disabled, id, className, splitOnComma = true }: TagInputProps) {
  const [draft, setDraft] = useState("");
  const autoId = useId();
  const inputId = id ?? autoId;

  function add(raw: string) {
    const words = raw
      .split(splitOnComma ? /[,،\n]/ : /\n/)
      .map((w) => w.trim())
      .filter(Boolean);
    const next = [...value];
    for (const w of words) if (!next.some((x) => x.toLowerCase() === w.toLowerCase())) next.push(w);
    if (next.length !== value.length) onChange(next);
    setDraft("");
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || (splitOnComma && (e.key === "," || e.key === "،"))) {
      e.preventDefault();
      if (draft.trim()) add(draft);
    } else if (e.key === "Backspace" && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  }

  return (
    <div
      className={cn(
        "flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
        disabled && "opacity-60",
        className,
      )}
    >
      {value.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-1 rounded-sm bg-surface-2 py-0.5 ps-2 pe-1 text-sm" dir="auto">
          {tag}
          {!disabled ? (
            <button
              type="button"
              onClick={() => onChange(value.filter((t) => t !== tag))}
              className="rounded-xs p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
              aria-label={removeLabel(tag)}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </span>
      ))}
      <input
        id={inputId}
        aria-label={label}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => draft.trim() && add(draft)}
        placeholder={placeholder}
        className="bidi-auto min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}
