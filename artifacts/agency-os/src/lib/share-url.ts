/**
 * The one place that builds public share links (content calendar, proposal, client portal).
 * Every link carries the token in the PATH (not `?token=`) so it does not leak through Referer headers or logs,
 * and respects the app's base path (`import.meta.env.BASE_URL`) through `withBase`.
 */
import { withBase } from "@/lib/api-fetch";

function absolute(path: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${withBase(path)}`;
}

/** `https://host/<base>/share/content/<token>`: the client content-calendar link. */
export function buildContentShareUrl(token: string): string {
  return absolute(`/share/content/${encodeURIComponent(token)}`);
}

/** `https://host/<base>/share/proposal/<token>`: the public proposal link. */
export function buildProposalShareUrl(token: string): string {
  return absolute(`/share/proposal/${encodeURIComponent(token)}`);
}

/** `https://host/<base>/portal/<token>`: the client portal link (token from `portalToken`). */
export function buildPortalUrl(token: string): string {
  return absolute(`/portal/${encodeURIComponent(token)}`);
}

/** Same as `buildContentShareUrl`; the name the content screens already import. */
export const buildShareUrl = buildContentShareUrl;
