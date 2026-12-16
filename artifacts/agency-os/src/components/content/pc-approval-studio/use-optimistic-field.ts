import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A post field that is edited with read-modify-write (the QC checklist, the shot list).
 *
 * Every change is applied to a local copy at once and saved in order, so two quick clicks build on each
 * other instead of both starting from the same stale server value and the second save overwriting the first.
 * The local copy is dropped once nothing is in flight and the server value has caught up (or changed).
 */
export function useOptimisticField<T>(
  postId: string | null | undefined,
  serverValue: T,
  save: (next: T, postId: string) => Promise<unknown>,
  onError: (err: unknown) => void,
): { value: T; update: (change: (base: T) => T) => Promise<boolean>; pending: boolean } {
  const [local, setLocal] = useState<{ postId: string; value: T } | null>(null);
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

  const value = local && local.postId === postId ? local.value : serverValue;
  latest.current = value;

  const serverKey = JSON.stringify(serverValue ?? null);
  useEffect(() => {
    if (inFlight.current === 0) setLocal(null);
  }, [serverKey, postId]);

  const update = useCallback(
    (change: (base: T) => T): Promise<boolean> => {
      if (!postId) return Promise.resolve(false);
      const next = change(latest.current);
      latest.current = next;
      setLocal({ postId, value: next });
      inFlight.current += 1;
      setPending(true);
      const run = chain.current
        .then(() => saveRef.current(next, postId))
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
