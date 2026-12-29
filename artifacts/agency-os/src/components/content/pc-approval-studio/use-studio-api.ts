/**
 * Every network call of the PC Approval Studio. All of them go through `apiJson` (token, 401 refresh, base
 * path, JSON in/out) and throw an `ApiError` carrying the server's message on a non-2xx, so a success toast
 * can only follow a successful write. Screens decide what to toast; `isPending` of each mutation is the
 * double-click guard.
 */
import { useMutation } from "@tanstack/react-query";
import { apiJson } from "@/lib/api-fetch";
import { buildUploadPatch } from "./studio-logic";
import type { PostRecord, ScriptScene, ShotItem } from "./types";
import type { RevisionPayload } from "./studio-logic";
import { usePostWrites } from "./use-post-writes";

export interface ShareInfo {
  id: string;
  clientId: string;
  shareToken?: string | null;
  isRevoked?: string | boolean | null;
  expiresAt?: string | null;
}

export interface GeneratedScript {
  success?: boolean;
  conceptHook: string;
  scriptBody: string;
  scriptScenes: ScriptScene[];
  shotList: ShotItem[];
}

export interface FastTrackPost {
  title: string;
  clientId: string;
  platform: string;
  format: string;
  assetsLink: string;
  mediaFiles: string[];
  caption: string;
}

export interface UpcomingCheck {
  success?: boolean;
  totalUrgent?: number;
}

/** Answer of batch-approve: `changed` lists the posts left alone because they were changed after they were opened. */
export interface BatchApproveResult {
  count?: number;
  changed?: string[];
  /** The approved posts as they are stored now. */
  posts?: PostRecord[];
}

const patchContentPost = (id: string, body: Record<string, unknown>) =>
  apiJson<PostRecord>(`/api/content/${encodeURIComponent(id)}`, { method: "PATCH", body });

/** Upload a file and return its URL. */
export async function uploadAsset(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);
  const data = await apiJson<{ url?: string; filePath?: string }>("/api/uploads", { method: "POST", body: formData });
  const url = data?.url || data?.filePath;
  if (!url) throw new Error("The upload finished but the server returned no file address");
  return url;
}

/** Existing share links of a client (managers receive the tokens). */
export const listClientShares = (clientId: string) =>
  apiJson<ShareInfo[]>(`/api/content/shares?clientId=${encodeURIComponent(clientId)}`);

/**
 * Writes take the post as the person had it on screen: approvals and saves that build on its content send its version,
 * so the server answers 409 instead of approving or overwriting something they have not seen.
 */
export function useStudioApi() {
  const writes = usePostWrites();

  const approve = (post: PostRecord, action: "internal-approve" | "client-approve") =>
    writes.write(post, ({ id, version }) =>
      apiJson(`/api/content/${encodeURIComponent(id)}/${action}`, { method: "POST", body: { version } }));

  const approveInternal = useMutation({ mutationFn: (post: PostRecord) => approve(post, "internal-approve") });

  const approveClient = useMutation({ mutationFn: (post: PostRecord) => approve(post, "client-approve") });

  const batchApprove = useMutation({
    mutationFn: (posts: PostRecord[]) =>
      writes.enqueue(async () => {
        const result = await apiJson<BatchApproveResult>("/api/content/batch-approve", {
          method: "POST",
          body: { ids: posts.map((p) => p.id), versions: Object.fromEntries(posts.map((p) => [p.id, writes.latest(p).version])) },
        });
        result?.posts?.forEach(writes.onStored);
        return result;
      }),
  });

  const routeRevision = useMutation({
    mutationFn: ({ post, payload }: { post: PostRecord; payload: RevisionPayload }) =>
      writes.write(post, ({ id }) =>
        apiJson(`/api/content/${encodeURIComponent(id)}/handoff`, {
          method: "POST",
          body: { action: "ROUTE_REVISION", payload },
        })),
  });

  /** A save that replaces content the person saw. */
  const saveOver = (post: PostRecord, body: Record<string, unknown>) =>
    writes.write(post, ({ id, version }) => patchContentPost(id, { ...body, version }));

  const checkUpcoming = useMutation({
    mutationFn: () => apiJson<UpcomingCheck>("/api/content/check-upcoming-approvals", { method: "POST" }),
  });

  /** `overwrites`: the body replaces content. Left out for one independent field (a person, the stage). */
  const patchPost = useMutation({
    mutationFn: ({ post, body, overwrites }: { post: PostRecord; body: Record<string, unknown>; overwrites?: boolean }) =>
      overwrites ? saveOver(post, body) : writes.write(post, ({ id }) => patchContentPost(id, body)),
  });

  /** Upload a file, then attach it to the post (media list, primary link, cover). */
  const uploadAndAttach = useMutation({
    mutationFn: async (args: {
      post: PostRecord;
      file: File;
      replaceSlide?: number | null;
      keepStatus?: boolean;
    }) => {
      const url = await uploadAsset(args.file);
      await writes.write(args.post, (post) =>
        patchContentPost(post.id, {
          ...buildUploadPatch({
            post,
            url,
            isImage: args.file.type.startsWith("image/"),
            replaceSlide: args.replaceSlide,
            keepStatus: args.keepStatus,
          }),
          version: post.version,
        }));
      return url;
    },
  });

  /** Ask the server for its script/shot-list template and save it on the post. */
  const applyScriptTemplate = useMutation({
    mutationFn: async (args: { post: PostRecord; topic: string }) => {
      const data = await apiJson<GeneratedScript>("/api/content/ai-script-generate", {
        method: "POST",
        body: {
          topic: args.topic,
          clientName: args.post.clientName || "our brand",
          platform: args.post.platform || "INSTAGRAM",
          format: args.post.format || args.post.contentType || "REEL",
        },
      });
      if (!data?.success || !Array.isArray(data.scriptScenes) || !Array.isArray(data.shotList)) {
        throw new Error("The script generator did not return a usable result");
      }
      await saveOver(args.post, {
        conceptHook: data.conceptHook,
        scriptBody: data.scriptBody,
        scriptScenes: data.scriptScenes,
        shotList: data.shotList,
      });
    },
  });

  const fastTrackUpload = useMutation({
    mutationFn: (posts: FastTrackPost[]) =>
      apiJson<{ count?: number }>("/api/content/batch-upload", { method: "POST", body: { posts } }),
  });

  const createShare = useMutation({
    mutationFn: ({ clientId, label }: { clientId: string; label: string }) =>
      apiJson<ShareInfo>("/api/content/shares", { method: "POST", body: { clientId, label } }),
  });

  return {
    approveInternal,
    approveClient,
    batchApprove,
    routeRevision,
    checkUpcoming,
    patchPost,
    saveOver,
    uploadAndAttach,
    applyScriptTemplate,
    fastTrackUpload,
    createShare,
  };
}

export type StudioApi = ReturnType<typeof useStudioApi>;
