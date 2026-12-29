import { useCallback, useEffect, useState } from "react";
import { ApiError, apiJson } from "@/lib/api-fetch";
import type { PublicPost, SharedCalendarData } from "./public-calendar-utils";

/** A message the client can act on, from whatever the share endpoints returned. */
export function describeLoadError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 410) return "This share link has expired or been revoked.";
    if (err.status === 404) return "This share link was not found. It may have been revoked or mistyped.";
    if (err.status === 429) return "Too many requests. Please wait a moment and try again.";
    if (err.status >= 500) return "The calendar service is having trouble right now. Please try again shortly.";
    return err.message || "Could not load the shared content calendar.";
  }
  if (err instanceof TypeError) return "Could not reach the server. Check your connection and try again.";
  return "Could not load the shared content calendar.";
}

export interface ChangeRequestForm {
  subject: string;
  category: string;
  description: string;
  priority: string;
  attachmentUrl: string;
}

export interface IdeaForm {
  title: string;
  description: string;
  platform: string;
  contentType: string;
  category: string;
}

/**
 * Loads one shared calendar (aborting the request when the token changes or the page unmounts) and exposes the
 * client actions. The token travels in the path only, never as `?token=` (Referer/log leaks).
 */
export function usePublicCalendar(shareToken: string) {
  const [data, setData] = useState<SharedCalendarData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!shareToken) {
      setData(null);
      setError("This link is missing its share token. Ask your account manager for the full link.");
      setIsLoading(false);
      return;
    }
    const controller = new AbortController();
    setIsLoading(true);
    setError(null);
    apiJson<SharedCalendarData>(`/public/calendar/${encodeURIComponent(shareToken)}`, { signal: controller.signal })
      .then((d) => {
        if (controller.signal.aborted) return;
        if (!d || !Array.isArray(d.posts)) throw new ApiError("The server sent an unreadable calendar", 200);
        setData(d);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setData(null);
        setError(describeLoadError(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [shareToken, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  const base = `/public/calendar/${encodeURIComponent(shareToken)}`;
  const replacePost = (updated: PublicPost) =>
    setData((prev) => (prev ? { ...prev, posts: prev.posts.map((p) => (p.id === updated.id ? updated : p)) } : prev));

  /** Loads the posts again without the loading screen and returns the current version of one of them. */
  const refreshPost = async (postId: string): Promise<PublicPost | undefined> => {
    const latest = await apiJson<SharedCalendarData>(base);
    setData(latest);
    return latest.posts.find((p) => p.id === postId);
  };

  return {
    data, error, isLoading, reload, refreshPost,
    approve: async (post: PublicPost) => {
      const updated = await apiJson<PublicPost>(`${base}/approve/${encodeURIComponent(post.id)}`, { method: "POST", body: { version: post.version } });
      replacePost(updated);
      return updated;
    },
    requestChanges: async (post: PublicPost, form: ChangeRequestForm) => {
      const updated = await apiJson<PublicPost>(`${base}/request-changes/${encodeURIComponent(post.id)}`, { method: "POST", body: { ...form, version: post.version } });
      replacePost(updated);
      return updated;
    },
    reject: async (post: PublicPost, reason: string) => {
      const updated = await apiJson<PublicPost>(`${base}/reject/${encodeURIComponent(post.id)}`, { method: "POST", body: { reason, version: post.version } });
      replacePost(updated);
      return updated;
    },
    submitIdea: async (form: IdeaForm) => {
      const created = await apiJson<PublicPost>(`${base}/ideas`, { method: "POST", body: form });
      setData((prev) => (prev ? { ...prev, posts: [...prev.posts, created] } : prev));
      return created;
    },
  };
}
