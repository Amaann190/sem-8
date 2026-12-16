import { getPostDateKey, isNeedsRevision, type PostRecord } from "../content-constants";
import type { StatusFilter } from "./types";

const DONE = ["PUBLISHED", "POSTED", "COMPLETED"];
const APPROVED = ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING"];

export function isRevisionPost(p: Pick<PostRecord, "needsRevision" | "approvalStatus">): boolean {
  return isNeedsRevision(p.needsRevision) || p.approvalStatus === "NEEDS_CHANGES";
}

export function matchesStatusFilter(p: PostRecord, filter: StatusFilter): boolean {
  if (filter === "ALL") return true;
  const st = String(p.status || "IDEA").toUpperCase();
  switch (filter) {
    case "PUBLISHED":
      return DONE.includes(st);
    case "APPROVED":
      return APPROVED.includes(st);
    case "REVISION":
      return isRevisionPost(p);
    case "PENDING":
      return !DONE.includes(st) && !APPROVED.includes(st);
    default:
      return true;
  }
}

export function matchesSearch(p: PostRecord, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return Boolean(
    p.caption?.toLowerCase().includes(q) ||
    p.platform?.toLowerCase().includes(q) ||
    p.status?.toLowerCase().includes(q) ||
    p.clientName?.toLowerCase().includes(q) ||
    p.title?.toLowerCase().includes(q),
  );
}

/** Soonest first; unscheduled posts last; ties by title. */
export function sortPostsBySchedule(posts: PostRecord[]): PostRecord[] {
  return posts.slice().sort((a, b) => {
    const aDate = a.scheduledAt ? new Date(a.scheduledAt).getTime() : Number.POSITIVE_INFINITY;
    const bDate = b.scheduledAt ? new Date(b.scheduledAt).getTime() : Number.POSITIVE_INFINITY;
    if (aDate !== bDate) return aDate - bDate;
    return (a.title ?? "").localeCompare(b.title ?? "");
  });
}

export function groupPostsByDay(posts: PostRecord[]): Record<string, PostRecord[]> {
  const byDay: Record<string, PostRecord[]> = {};
  for (const p of posts) {
    if (!p.scheduledAt) continue;
    const key = getPostDateKey(p.scheduledAt);
    if (!key) continue;
    (byDay[key] ??= []).push(p);
  }
  return byDay;
}

/** Clients whose content the calendar shows: active, and not categorised INACTIVE/CHURNED. */
export function isActiveClientLike(status: string | null | undefined, category: string | null | undefined): boolean {
  const st = String(status || "ACTIVE").toUpperCase();
  const cat = String(category || "").toUpperCase();
  return st === "ACTIVE" && cat !== "INACTIVE" && cat !== "CHURNED";
}
