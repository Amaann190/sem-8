import { useCallback, useEffect, useRef, useState } from "react";
import { applyPinToNote, pinTag } from "./studio-logic";
import type { Pin } from "./types";

/**
 * The reviewer's unsent feedback for the selected post: the note and the dropped pin. Cleared only when the
 * selected post changes (never on a data refetch), so half-typed feedback survives background refreshes.
 */
export function useRevisionDraft(postId: string | undefined) {
  const [revisionNote, setRevisionNote] = useState("");
  const [pendingPin, setPendingPin] = useState<Pin | null>(null);
  const lastTag = useRef<string | null>(null);

  const clear = useCallback(() => {
    setRevisionNote("");
    setPendingPin(null);
    lastTag.current = null;
  }, []);

  useEffect(() => {
    clear();
  }, [postId, clear]);

  /** Drop (or move) the pin; the note gets exactly one pin tag. */
  const dropPin = useCallback((pin: Pin) => {
    const tag = pinTag(pin);
    setRevisionNote((prev) => applyPinToNote(prev, lastTag.current, tag));
    lastTag.current = tag;
    setPendingPin(pin);
  }, []);

  return { revisionNote, setRevisionNote, pendingPin, dropPin, clear };
}

export type RevisionDraft = ReturnType<typeof useRevisionDraft>;
