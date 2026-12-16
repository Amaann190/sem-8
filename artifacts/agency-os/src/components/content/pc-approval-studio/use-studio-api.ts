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

export const patchContentPost = (id: string, body: Record<string, unknown>) =>
  apiJson(`/api/content/${encodeURIComponent(id)}`, { method: "PATCH", body });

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

export function useStudioApi() {
  const approveInternal = useMutation({
    mutationFn: (id: string) => apiJson(`/api/content/${encodeURIComponent(id)}/internal-approve`, { method: "POST" }),
  });

  const approveClient = useMutation({
    mutationFn: (id: string) => apiJson(`/api/content/${encodeURIComponent(id)}/client-approve`, { method: "POST" }),
  });

  const batchApprove = useMutation({
    mutationFn: (ids: string[]) => apiJson<{ count?: number }>("/api/content/batch-approve", { method: "POST", body: { ids } }),
  });

  const routeRevision = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: RevisionPayload }) =>
      apiJson(`/api/content/${encodeURIComponent(id)}/handoff`, {
        method: "POST",
        body: { action: "ROUTE_REVISION", payload },
      }),
  });

  const checkUpcoming = useMutation({
    mutationFn: () => apiJson<UpcomingCheck>("/api/content/check-upcoming-approvals", { method: "POST" }),
  });

  const patchPost = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patchContentPost(id, body),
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
      const patch = buildUploadPatch({
        post: args.post,
        url,
        isImage: args.file.type.startsWith("image/"),
        replaceSlide: args.replaceSlide,
        keepStatus: args.keepStatus,
      });
      await patchContentPost(args.post.id, patch);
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
      await patchContentPost(args.post.id, {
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
    uploadAndAttach,
    applyScriptTemplate,
    fastTrackUpload,
    createShare,
  };
}

export type StudioApi = ReturnType<typeof useStudioApi>;
