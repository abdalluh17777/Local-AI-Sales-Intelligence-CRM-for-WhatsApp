import { useState } from "react";

import { hardFlags, isEdited, softFlags } from "@/features/shared-wa/aiPolicy";

/** State of one AI text under the offer policy (aiPolicy.ts): view / edit, and what may be used. */
export interface AiGate {
  hard: string[];
  soft: string[];
  /** A soft flag: «استخدم» waits for an edited text. */
  gated: boolean;
  /** A hard flag: the text is never used (the API does not offer it; defensive for older rows / raw outputs). */
  blocked: boolean;
  editing: boolean;
  /** The editor's text. */
  text: string;
  /** The editor's text differs from the suggestion. */
  edited: boolean;
  /** The suggestion as written may be used. */
  canUseOriginal: boolean;
  /** The editor's text may be used. */
  canUseEdited: boolean;
  startEdit: () => void;
  cancelEdit: () => void;
  setText: (text: string) => void;
}

export function useAiGate(original: string, flags?: readonly unknown[] | null): AiGate {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(original);
  const hard = hardFlags(flags);
  const soft = softFlags(flags);
  const blocked = hard.length > 0;
  const gated = soft.length > 0;
  const edited = isEdited(original, text);
  return {
    hard,
    soft,
    gated,
    blocked,
    editing,
    text,
    edited,
    canUseOriginal: !blocked && !gated && original.trim().length > 0,
    canUseEdited: !blocked && text.trim().length > 0 && (!gated || edited),
    startEdit: () => {
      setText(original);
      setEditing(true);
    },
    cancelEdit: () => setEditing(false),
    setText,
  };
}
