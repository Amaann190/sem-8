import { useCallback, useEffect, useRef, useState } from "react";
import type { PostRecord } from "./types";

/**
 * A post field that is edited with read-modify-write (the QC checklist, the shot list).
 *
 * Every change is applied to a local copy at once and saved in order, so two quick clicks build on each
 * other instead of both starting from the same stale server value and the second save overwriting the first.
 * The local copy is dropped once nothing is in flight and the server value has caught up (or changed).
 * `save` gets the post the local copy started from, so its version says which server value the change builds on.
 */
export function useOptimisticField<T>(
  post: PostRecord | null,
  serverValue: T,
  save: (next: T, post: PostRecord) => Promise<unknown>,
  onError: (err: unknown) => void,
): { value: T; update: (change: (base: T) => T) => Promise<boolean>; pending: boolean } {
  const postId = post?.id;
  const [local, setLocal] = useState<{ post: PostRecord; value: T } | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef<T>(serverValue);
  const serverRef = useRef<T>(serverValue);
  const saveRef = useRef(save);
  const errorRef = useRef(onError);
  saveRef.current = save;
  errorRef.current = onError;
  serverRef.current = serverValue;

  const mine = local && local.post.id === postId ? local : null;
  const value = mine ? mine.value : serverValue;
  latest.current = value;
  const startedFrom = useRef(post);
  startedFrom.current = mine ? mine.post : post;

  const serverKey = JSON.stringify(serverValue ?? null);
  useEffect(() => {
    if (inFlight.current === 0) setLocal(null);
  }, [serverKey, postId]);

  const update = useCallback(
    (change: (base: T) => T): Promise<boolean> => {
      const from = startedFrom.current;
      if (!from) return Promise.resolve(false);
      const next = change(latest.current);
      latest.current = next;
      setLocal({ post: from, value: next });
      inFlight.current += 1;
      setPending(true);
      const run = chain.current
        .then(() => saveRef.current(next, from))
        .then(
          () => true,
          (err: unknown) => {
            errorRef.current(err);
            setLocal(null);
            return false;
          },
        );
      chain.current = run.then(() => {
        inFlight.current -= 1;
        if (inFlight.current === 0) {
          setPending(false);
          if (JSON.stringify(serverRef.current ?? null) === JSON.stringify(latest.current ?? null)) setLocal(null);
        }
      });
      return run;
    },
    [postId],
  );

  return { value, update, pending };
}
