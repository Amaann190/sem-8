/** Pure helpers for the client-facing shared content calendar. */
import { getPostDateKey } from "@/components/content/content-logic";

export interface PublicPost {
  id: string;
  clientId?: string | null;
  title?: string | null;
  caption?: string | null;
  platform?: string | null;
  contentType?: string | null;
  format?: string | null;
  status?: string | null;
  approvalStatus?: string | null;
  scheduledAt?: string | null;
  mediaUrls?: string[] | null;
  mediaFiles?: string[] | null;
  assetsLink?: string | null;
  coverImageUrl?: string | null;
  ideation?: string | null;
  script?: string | null;
  rejectionNote?: string | null;
  needsRevision?: string | boolean | null;
  /** Sent back with the client's decision, so it counts only for the version they looked at. */
  version?: number;
  /** True only while the post is waiting for the client's decision (the server enforces the same rule). */
  canReview?: boolean;
}

export interface SharedCalendarData {
  label: string;
  clientId: string;
  clientName: string;
  clientLogo?: string | null;
  expiresAt?: string | null;
  posts: PublicPost[];
}

export function extractHashtags(caption?: string | null): string[] {
  if (!caption) return [];
  const tags = caption.match(/#[a-zA-Z0-9_]+/g);
  return tags ? Array.from(new Set(tags)) : [];
}

/** Colour of a calendar tile by approval state. The legend renders from the same table, so they cannot drift apart. */
export const APPROVAL_TONES: Record<string, { legend: string; dot: string; tile: string }> = {
  APPROVED: {
    legend: "text-emerald-700 dark:text-emerald-400",
    dot: "bg-emerald-500",
    tile: "bg-emerald-50/80 hover:bg-emerald-100/90 border-emerald-200 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/60 dark:border-emerald-800",
  },
  PENDING: {
    legend: "text-info",
    dot: "bg-blue-500",
    tile: "bg-blue-50/80 hover:bg-blue-100/90 border-blue-200 dark:bg-blue-950/40 dark:hover:bg-blue-950/60 dark:border-blue-800",
  },
  NEEDS_CHANGES: {
    legend: "text-amber-700 dark:text-amber-400",
    dot: "bg-amber-500",
    tile: "bg-amber-50/80 hover:bg-amber-100/90 border-amber-200 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 dark:border-amber-800",
  },
  REJECTED: {
    legend: "text-destructive",
    dot: "bg-red-500",
    tile: "bg-red-50/80 hover:bg-red-100/90 border-red-200 dark:bg-red-950/40 dark:hover:bg-red-950/60 dark:border-red-800",
  },
};

export const APPROVAL_LEGEND: Array<{ key: keyof typeof APPROVAL_TONES; label: string }> = [
  { key: "APPROVED", label: "Approved" },
  { key: "PENDING", label: "Pending Review" },
  { key: "NEEDS_CHANGES", label: "Changes Requested" },
  { key: "REJECTED", label: "Rejected" },
];

export function approvalTone(approvalStatus: string | null | undefined) {
  return APPROVAL_TONES[approvalStatus ?? "PENDING"] ?? APPROVAL_TONES.PENDING;
}

export function groupByDay(posts: PublicPost[]): Record<string, PublicPost[]> {
  const out: Record<string, PublicPost[]> = {};
  for (const p of posts) {
    const key = p.scheduledAt ? getPostDateKey(p.scheduledAt) : null;
    if (key) (out[key] ??= []).push(p);
  }
  return out;
}

/** Posts with no (valid) schedule date: client ideas and unscheduled drafts, which have no calendar cell. */
export function unscheduledPosts(posts: PublicPost[]): PublicPost[] {
  return posts.filter((p) => !p.scheduledAt || !getPostDateKey(p.scheduledAt));
}

/**
 * The month the calendar should open on: this month when it has posts (or there are none at all), otherwise
 * the next month that has posts, otherwise the most recent one. `YYYY-MM` in and out.
 */
export function pickInitialMonth(posts: PublicPost[], currentMonthKey: string): string {
  const months = new Set<string>();
  for (const p of posts) {
    const key = p.scheduledAt ? getPostDateKey(p.scheduledAt) : null;
    if (key) months.add(key.slice(0, 7));
  }
  if (months.size === 0 || months.has(currentMonthKey)) return currentMonthKey;
  const sorted = Array.from(months).sort();
  return sorted.find((m) => m > currentMonthKey) ?? sorted[sorted.length - 1];
}

const hasTimePart = (iso: string) => /T\d{2}:\d{2}/.test(iso) && !/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)?$/.test(iso);

/** Time of day in IST for a scheduled-at value, or "" when it is a plain date (a date-only value has no time to show). */
export function formatScheduleTime(scheduledAt: string | null | undefined): string {
  if (!scheduledAt || !hasTimePart(scheduledAt)) return "";
  const d = new Date(scheduledAt);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true })
    .format(d)
    .toUpperCase();
}

/** "Friday, July 24, 2026 at 06:30 PM" (the time part is left out for a plain date). */
export function formatScheduleLabel(scheduledAt: string | null | undefined): string {
  const key = scheduledAt ? getPostDateKey(scheduledAt) : null;
  if (!key) return "";
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${key}T00:00:00Z`));
  const time = formatScheduleTime(scheduledAt);
  return time ? `${day} at ${time}` : day;
}
