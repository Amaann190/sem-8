/**
 * Data hooks for the content calendar screens (everything that talks to /api/content-posts and
 * /api/content/shares). Every write goes through `apiJson`, so a non-2xx response throws an error whose
 * message is the server's message and no caller can show a success toast for a failed write.
 */
import { useQuery, useQueryClient, useMutation, type QueryClient } from "@tanstack/react-query";
import { getListContentPostsQueryKey, getListTasksQueryKey } from "@workspace/api-client-react";
import { ApiError, apiJson } from "@/lib/api-fetch";
import type { PostRecord } from "./content-constants";

/** Body of POST/PATCH /api/content-posts (the server validates and ignores what it does not know). */
export type PostPayload = Record<string, unknown>;

const LIFECYCLE_KEY = "content-post-lifecycle";

export function invalidateContentQueries(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: [LIFECYCLE_KEY] });
  qc.invalidateQueries({ queryKey: getListContentPostsQueryKey() });
  qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
}

/** Puts the row a write returned into the loaded lists, so the next action names its version before the lists have reloaded. */
export function storeInLists(qc: QueryClient, row: Partial<PostRecord> | null | undefined) {
  if (!row?.id) return;
  qc.setQueriesData<PostRecord[]>({ queryKey: getListContentPostsQueryKey() }, (list) =>
    Array.isArray(list)
      ? list.map((p) => (p.id === row.id && (p.version ?? 0) < (row.version ?? 0) ? { ...p, ...row } : p))
      : list);
}

/** Create / update / delete a content post and refresh the content + task caches afterwards. */
export function useContentPostMutations() {
  const qc = useQueryClient();
  const refresh = () => invalidateContentQueries(qc);

  const create = useMutation<PostRecord, Error, PostPayload>({
    mutationFn: (data) => apiJson<PostRecord>("/api/content-posts", { method: "POST", body: data }),
    onSuccess: refresh,
  });
  const update = useMutation<PostRecord, Error, { id: string; data: PostPayload }>({
    mutationFn: ({ id, data }) =>
      apiJson<PostRecord>(`/api/content-posts/${encodeURIComponent(id)}`, { method: "PATCH", body: data }),
    onSuccess: (row) => {
      storeInLists(qc, row);
      refresh();
    },
    // 409: the post is not what the screen shows any more. Load its real state; the user's own edits stay in the form.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) refresh();
    },
  });
  const remove = useMutation<void, Error, { id: string }>({
    mutationFn: ({ id }) => apiJson<void>(`/api/content-posts/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  return { create, update, remove };
}

/** POST /content-posts/auto-assign-month for one month (and optionally one client). */
export function useAutoAssignMonth() {
  const qc = useQueryClient();
  return useMutation<{ assignedCount: number; skippedCount?: number }, Error, { month: string; clientId?: string }>({
    mutationFn: (body) => apiJson("/api/content-posts/auto-assign-month", { method: "POST", body }),
    onSuccess: () => invalidateContentQueries(qc),
  });
}

/** Manager confirms a client approval on the client's behalf; `version` is the post they looked at. */
export function useClientApprove() {
  const qc = useQueryClient();
  return useMutation<{ post?: PostRecord } | null, Error, { id: string; version?: number }>({
    mutationFn: ({ id, version }) =>
      apiJson(`/api/content/${encodeURIComponent(id)}/client-approve`, { method: "POST", body: { version } }),
    onSuccess: (answer) => {
      storeInLists(qc, answer?.post);
      invalidateContentQueries(qc);
    },
    // 409: the post was changed or is no longer In Review; refresh so the screen shows its real state next to the server's message.
    onError: (err) => {
      if ((err as { status?: number } | null)?.status === 409) invalidateContentQueries(qc);
    },
  });
}

/** Upload one file to /api/uploads; resolves with the stored file's URL. */
export function useUploadFile() {
  return useMutation<{ url: string }, Error, File>({
    mutationFn: async (file) => {
      const formData = new FormData();
      formData.append("file", file);
      const data = await apiJson<{ url?: string }>("/api/uploads", { method: "POST", body: formData });
      if (!data?.url) throw new Error("Upload finished but the server returned no file URL");
      return { url: data.url };
    },
  });
}

/** Regenerate / revoke / delete a client share link; `onDone` runs after each successful change. */
export function useShareLinkActions(onDone: () => void) {
  const base = (id: string) => `/api/content/shares/${encodeURIComponent(id)}`;
  const regenerate = useMutation<unknown, Error, string>({
    mutationFn: (id) => apiJson(`${base(id)}/regenerate`, { method: "POST" }),
    onSuccess: onDone,
  });
  const setRevoked = useMutation<unknown, Error, { id: string; isRevoked: boolean }>({
    mutationFn: ({ id, isRevoked }) => apiJson(base(id), { method: "PATCH", body: { isRevoked } }),
    onSuccess: onDone,
  });
  const remove = useMutation<unknown, Error, string>({
    mutationFn: (id) => apiJson(base(id), { method: "DELETE" }),
    onSuccess: onDone,
  });
  return { regenerate, setRevoked, remove };
}

// ─── Delivery lifecycle (final upload -> publish -> verify) ─────────────────────────────────────

export interface CreativeVersionItem {
  id: string;
  versionNumber: number;
  stage: string;
  fileUrl: string;
  fileName?: string | null;
  fileType?: string | null;
  uploadedByName?: string;
  note?: string | null;
  approvalStatus: string;
  isInvalidated: boolean;
  invalidatedReason?: string | null;
  createdAt: string;
  comments: Array<{ id: string; userName: string; comment: string; timestampSec?: number | null; createdAt: string }>;
}

/** The delivery-state columns of a content post (the list endpoint does not return them). */
export interface PostLifecycle {
  status?: string | null;
  internalApprovalStatus?: string | null;
  approvalStatus?: string | null;
  clientApprovalStatus?: string | null;
  finalUploadStatus?: string | null;
  publishingStatus?: string | null;
  verificationStatus?: string | null;
  finalFileName?: string | null;
  finalFileType?: string | null;
  finalFileVersion?: string | null;
  finalStorageLocation?: string | null;
  publishedPlatform?: string | null;
  publishedAccount?: string | null;
  publishedUrl?: string | null;
  publicationProofUrl?: string | null;
  platform?: string | null;
  assetsLink?: string | null;
}

/** True once any delivery-state column is present (null counts: the column exists, nothing is set). */
export function hasLifecycleFields(p: PostLifecycle | null | undefined): boolean {
  return Boolean(p) && (
    p!.finalUploadStatus !== undefined ||
    p!.publishingStatus !== undefined ||
    p!.verificationStatus !== undefined ||
    p!.clientApprovalStatus !== undefined
  );
}

function lifecycleKey(postId: string) {
  return [LIFECYCLE_KEY, postId] as const;
}

/**
 * Delivery state of one post. `GET /api/content-posts` returns a trimmed column list without the lifecycle
 * fields, so this asks `GET /api/content/:id` for the full row. When the server has no such route yet (404/405)
 * the panel falls back to whatever the list row carries, plus the full row each lifecycle action returns.
 */
export function usePostLifecycle(post: PostRecord & PostLifecycle) {
  const qc = useQueryClient();
  const key = lifecycleKey(post.id);
  const query = useQuery<PostLifecycle | null>({
    queryKey: key,
    enabled: Boolean(post.id),
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await apiJson<PostLifecycle>(`/api/content/${encodeURIComponent(post.id)}`, { signal });
      } catch (err) {
        // No single-post route (404/405), or the SPA fallback answered (unreadable 200): not an error.
        if (err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 200)) return null;
        throw err;
      }
    },
  });
  const lifecycle: PostLifecycle = { ...post, ...(query.data ?? {}) };
  const known = hasLifecycleFields(lifecycle);
  /** Merge the full row a lifecycle action returned, so the badges update at once. */
  const applyUpdate = (row: PostLifecycle | null | undefined) => {
    if (!row || typeof row !== "object") return;
    qc.setQueryData<PostLifecycle | null>(key, (prev) => ({ ...(prev ?? {}), ...row }));
  };
  return { lifecycle, known, applyUpdate, isLoading: query.isLoading };
}

export function usePostVersions(postId: string) {
  return useQuery<CreativeVersionItem[]>({
    queryKey: ["/api/content-posts", postId, "versions"],
    enabled: Boolean(postId),
    queryFn: ({ signal }) =>
      apiJson<CreativeVersionItem[]>(`/api/content-posts/${encodeURIComponent(postId)}/versions`, { signal }),
  });
}

export function useLifecycleActions(postId: string, onChanged: (row?: PostLifecycle) => void) {
  const base = `/api/content-posts/${encodeURIComponent(postId)}`;
  const qc = useQueryClient();
  // Each of these moves the post, so the calendar, the open form and the task board read it again.
  const changed = (row?: PostLifecycle) => {
    onChanged(row);
    storeInLists(qc, row as Partial<PostRecord> | undefined);
    invalidateContentQueries(qc);
  };
  const refreshOnConflict = (err: Error) => {
    if (err instanceof ApiError && err.status === 409) invalidateContentQueries(qc);
  };
  const uploadVersion = useMutation<
    { approvalInvalidated?: boolean; version: { versionNumber: number }; post?: PostLifecycle },
    Error,
    Record<string, unknown>
  >({
    mutationFn: (body) => apiJson(`${base}/versions`, { method: "POST", body }),
    onSuccess: (data) => changed(data.post),
    onError: refreshOnConflict,
  });
  const addComment = useMutation<unknown, Error, { versionId: string; comment: string; timestampSec?: number }>({
    mutationFn: ({ versionId, ...body }) =>
      apiJson(`${base}/versions/${encodeURIComponent(versionId)}/comments`, { method: "POST", body }),
    onSuccess: () => onChanged(),
  });
  const finalUpload = useMutation<PostLifecycle, Error, Record<string, unknown>>({
    mutationFn: (body) => apiJson<PostLifecycle>(`${base}/final-upload`, { method: "POST", body }),
    onSuccess: changed,
    onError: refreshOnConflict,
  });
  const publish = useMutation<PostLifecycle, Error, Record<string, unknown>>({
    mutationFn: (body) => apiJson<PostLifecycle>(`${base}/publish`, { method: "POST", body }),
    onSuccess: changed,
    onError: refreshOnConflict,
  });
  const verify = useMutation<PostLifecycle, Error, void>({
    mutationFn: () => apiJson<PostLifecycle>(`${base}/verify-publication`, { method: "POST" }),
    onSuccess: changed,
    onError: refreshOnConflict,
  });
  return { uploadVersion, addComment, finalUpload, publish, verify };
}
