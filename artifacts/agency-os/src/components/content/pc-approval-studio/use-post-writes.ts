import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { storeInLists } from "../use-content-api";
import type { PostRecord } from "./types";

/**
 * The studio's writes to content posts. The server refuses a save or approval that names an older version than the
 * stored one, and every write raises the version, so the studio's own quick clicks must not conflict with each other:
 * writes run one at a time, and each starts from what the previous one stored. A change by somebody else is never
 * skipped over that way: only a row that directly follows the version on screen counts as our own.
 * `onStored` gets each row the server stored, so the other screens (the edit drawer) start from it too.
 */
export function createPostWrites(onStored: (row: Partial<PostRecord>) => void) {
  /** What our own write made of a version, by "post id:version it started from". */
  const own = new Map<string, Partial<PostRecord>>();
  let queue: Promise<unknown> = Promise.resolve();

  /** The post as it was on screen, plus this studio's own writes since then. */
  const latest = (post: PostRecord): PostRecord => {
    let current = post;
    for (;;) {
      const row = own.get(`${current.id}:${current.version}`);
      if (!row) return current;
      current = { ...current, ...row };
    }
  };

  const enqueue = <T>(send: () => Promise<T>): Promise<T> => {
    const result = queue.then(send);
    queue = result.catch(() => undefined);
    return result;
  };

  /** Runs one write for a post. `send` gets the post to build the request from and resolves with the server's answer. */
  const write = <T>(post: PostRecord, send: (latest: PostRecord) => Promise<T>): Promise<T> =>
    enqueue(async () => {
      const from = latest(post);
      const answer = await send(from);
      const row = ((answer as { post?: PostRecord } | null)?.post ?? answer) as Partial<PostRecord> | null | undefined;
      if (from.version !== undefined && row?.id === from.id && row.version === from.version + 1) own.set(`${from.id}:${from.version}`, row);
      if (row?.id === from.id) onStored(row);
      return answer;
    });

  return { latest, enqueue, write, onStored };
}

export type PostWrites = ReturnType<typeof createPostWrites>;

export function usePostWrites(): PostWrites {
  const qc = useQueryClient();
  return useState(() => createPostWrites((row) => storeInLists(qc, row)))[0];
}
