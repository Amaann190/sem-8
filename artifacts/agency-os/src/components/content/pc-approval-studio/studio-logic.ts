/**
 * Pure rules of the PC Approval Studio: which month a post belongs to, which posts can be approved, which
 * status moves the stepper may make, and how upload / revision payloads are built. No React, no network,
 * so every rule here is unit-tested (tests/unit/pc-approval-studio-logic.test.ts).
 */
import { currentMonthIST, toISTDateString, todayIST } from "@/lib/ist";
import { PRODUCTION_STAGES } from "../post-moves";
import type { PostRecord, Pin, RevisionTarget } from "./types";

// ─── statuses ───────────────────────────────────────────────────────────

/**
 * Posts that are already past approval (approved, scheduled or live). COMPLETED is what the server sets when a
 * published post has been verified; without it here such a post showed "Overdue approval" at the Idea stage.
 */
export const FINAL_STATUSES = ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"] as const;
/** Posts the stepper must never move (the publishing pipeline owns them). */
export const LOCKED_STATUSES = ["SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"] as const;

const STATUS_LABELS: Record<string, string> = {
  IDEA: "Idea",
  SCRIPTING: "Scripting",
  SHOOTING: "Shooting",
  DESIGNING: "Designing",
  PRODUCTION: "Production",
  IN_REVIEW: "In Review",
  ADMIN_APPROVED: "Approved",
  SCHEDULED: "Scheduled",
  SCHEDULING: "Scheduling",
  PUBLISHED: "Published",
  POSTED: "Posted",
};

export function statusLabel(status?: string | null): string {
  const key = status || "IDEA";
  if (STATUS_LABELS[key]) return STATUS_LABELS[key];
  return key.charAt(0) + key.slice(1).toLowerCase().replace(/_/g, " ");
}

const isFinal = (status?: string | null) => (FINAL_STATUSES as readonly string[]).includes(status || "");

/** Pipeline stage 0-4 (Idea, Shoot, Edit, Review, Scheduled) of a status. Unknown statuses map to the start. */
export function getStageStep(status: string = "IDEA"): number {
  if (status === "IDEA" || status === "SCRIPTING") return 0;
  if (status === "SHOOTING") return 1;
  if (status === "PRODUCTION" || status === "DESIGNING") return 2;
  if (status === "IN_REVIEW") return 3;
  if (isFinal(status)) return 4;
  return 0;
}

// ─── dates (one rule: the calendar day the post is filed under, in IST) ──

/**
 * "YYYY-MM-DD" of a stored date. Date-only and zone-less datetime text ("2026-11-10", "2026-11-10T09:00") keep
 * the day they were typed with; anything carrying a zone ("...Z", "+05:30") is an instant and is read in IST.
 */
export function dateKeyOf(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "string") {
    const text = raw.trim();
    const m = text.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m && !/T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return m[1];
  }
  const d = raw instanceof Date ? raw : new Date(raw as string | number);
  if (Number.isNaN(d.getTime())) return null;
  return toISTDateString(d);
}

/** Whole days from one "YYYY-MM-DD" to another (calendar arithmetic; never -0). */
export function dayDiff(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split("-").map(Number);
  const [ty, tm, td] = toKey.split("-").map(Number);
  const diff = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
  return diff === 0 ? 0 : diff;
}

/** The month ("YYYY-MM") a post is browsed under: scheduled day, else shoot day, else created day. */
export function postMonthKey(post: Pick<PostRecord, "scheduledAt" | "shootDate" | "createdAt">): string | null {
  const key = dateKeyOf(post.scheduledAt) ?? dateKeyOf(post.shootDate) ?? dateKeyOf(post.createdAt);
  return key ? key.slice(0, 7) : null;
}

/** Months that have at least one post, newest first. Dropdown, counts and the list all use `postMonthKey`. */
export function buildAvailableMonths(posts: PostRecord[]): string[] {
  const set = new Set<string>();
  for (const p of posts) {
    const key = postMonthKey(p);
    if (key) set.add(key);
  }
  return Array.from(set).sort().reverse();
}

/** The current month when it has posts, otherwise the newest month with posts, otherwise the current month. */
export function chooseDefaultMonth(available: string[], current: string = currentMonthIST()): string {
  if (available.includes(current)) return current;
  return available[0] ?? current;
}

export function filterPostsByMonth(posts: PostRecord[], month: string): PostRecord[] {
  if (month === "ALL") return posts;
  return posts.filter((p) => postMonthKey(p) === month);
}

export function countPostsInMonth(posts: PostRecord[], month: string): number {
  return filterPostsByMonth(posts, month).length;
}

/** "YYYY-MM" shifted by whole months (negative = earlier). */
export function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12 + 12) % 12;
  return `${ny}-${String(nm + 1).padStart(2, "0")}`;
}

/** Posted within the next 0-2 days (today in IST counts). */
export function isWithinApprovalWindow(scheduledAt?: string | null, today: string = todayIST()): boolean {
  const key = dateKeyOf(scheduledAt);
  if (!key) return false;
  const days = dayDiff(today, key);
  return days >= 0 && days <= 2;
}

/** Scheduled day already passed and the post never reached approval. */
export function isOverdueApproval(
  post: Pick<PostRecord, "scheduledAt" | "status"> | null | undefined,
  today: string = todayIST(),
): boolean {
  const key = dateKeyOf(post?.scheduledAt);
  if (!key) return false;
  return dayDiff(today, key) < 0 && !isFinal(post?.status);
}

/** Going out within 2 days and a manager has not approved it yet (posts already approved or live are exempt). */
export function isApprovalDue(post: PostRecord, today: string = todayIST()): boolean {
  if (isFinal(post.status)) return false;
  return isWithinApprovalWindow(post.scheduledAt, today) && post.internalApprovalStatus !== "APPROVED";
}

/** One definition of "needs review" for both the filter and the counter. */
export function isAwaitingReview(post: PostRecord, today: string = todayIST()): boolean {
  const status = post.status || "";
  if (status === "IN_REVIEW") return true;
  if (isFinal(status)) return false;
  if (post.internalApprovalStatus === "PENDING") return true;
  return isApprovalDue(post, today);
}

// ─── approval gating ────────────────────────────────────────────────────

export interface Gate {
  ok: boolean;
  reason?: string;
}

/**
 * Approve / batch-approve are only for posts that are In Review. The server forces IN_REVIEW on
 * internal-approve and ADMIN_APPROVED on batch-approve, and refuses a post in any other stage.
 */
export function approvalGate(post: Pick<PostRecord, "status"> | null | undefined): Gate {
  if (!post) return { ok: false, reason: "No post selected." };
  const status = post.status || "IDEA";
  if (status === "IN_REVIEW") return { ok: true };
  if (isFinal(status)) {
    return { ok: false, reason: `This post is already ${statusLabel(status).toLowerCase()}; there is nothing left to approve.` };
  }
  return { ok: false, reason: `Approval opens once the post reaches In Review (it is ${statusLabel(status)} now).` };
}

/** Ids from `ids` that exist in `posts` and may be approved. */
export function approvableIds(posts: PostRecord[], ids: string[]): string[] {
  const byId = new Map(posts.map((p) => [p.id, p]));
  return ids.filter((id) => {
    const post = byId.get(id);
    return post ? approvalGate(post).ok : false;
  });
}

// ─── stepper transitions ────────────────────────────────────────────────

export type StepCheck =
  | { allowed: true; confirm?: { title: string; description: string; confirmLabel: string } }
  | { allowed: false; reason: string; silent?: boolean };

/**
 * May the pipeline stepper write `targetStatus` for this post?
 *  - published / posted / scheduling posts are locked,
 *  - SCHEDULED needs a manager, a scheduled date and an approved post (both approvals, and past the review stage),
 *  - moving back to an earlier stage asks for confirmation,
 *  - re-clicking the current stage is a no-op.
 */
export function checkStepTransition(args: {
  post: Pick<PostRecord, "status" | "approvalStatus" | "internalApprovalStatus" | "scheduledAt">;
  targetStatus: string;
  isManager: boolean;
}): StepCheck {
  const { post, targetStatus, isManager } = args;
  const current = post.status || "IDEA";

  if ((LOCKED_STATUSES as readonly string[]).includes(current)) {
    return { allowed: false, reason: `A ${statusLabel(current).toLowerCase()} post can't be moved from the studio.` };
  }

  if (current === "CANCELLED") {
    return { allowed: false, reason: "A cancelled post can't be moved from the studio." };
  }

  if (targetStatus === "SCHEDULED") {
    if (current === "SCHEDULED") return { allowed: false, reason: "Already scheduled.", silent: true };
    if (!isManager) {
      return { allowed: false, reason: "Content approval and scheduling can only be done by a manager or administrator." };
    }
    // Approvals on a post still in production belong to an earlier version of it.
    const inProduction = (PRODUCTION_STAGES as readonly string[]).includes(current);
    if (inProduction || post.approvalStatus !== "APPROVED" || post.internalApprovalStatus !== "APPROVED") {
      return { allowed: false, reason: "Approve the post (manager and client) before scheduling it." };
    }
    if (!dateKeyOf(post.scheduledAt)) {
      return { allowed: false, reason: "Set a scheduled date (Edit Details) before scheduling the post." };
    }
    return { allowed: true };
  }

  if (targetStatus === "ADMIN_APPROVED") {
    return { allowed: false, reason: "Use the approval buttons to approve a post." };
  }

  const fromStep = getStageStep(current);
  const toStep = getStageStep(targetStatus);
  if (toStep === fromStep) {
    return { allowed: false, reason: "The post is already at this stage.", silent: true };
  }

  if (toStep < fromStep) {
    const wasApproved = post.internalApprovalStatus === "APPROVED" || post.approvalStatus === "APPROVED" || isFinal(current);
    return {
      allowed: true,
      confirm: {
        title: `Move back to ${statusLabel(targetStatus)}?`,
        description: wasApproved
          ? `This post is ${statusLabel(current)}. Moving it back takes it out of the approval and publishing queue, and it has to be approved again.`
          : `This post is ${statusLabel(current)}. Moving it back to an earlier stage reopens that stage's work.`,
        confirmLabel: "Move back",
      },
    };
  }

  return { allowed: true };
}

// ─── payload builders ───────────────────────────────────────────────────

export function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function pinTag(pin: Pin): string {
  return `@${formatClock(pin.timeSec)} [Pin at ${pin.x}%, ${pin.y}%]: `;
}

/** Put the pin tag in the note: replace the previous pin's tag (a new click moves the pin), else append it. */
export function applyPinToNote(note: string, previousTag: string | null, nextTag: string): string {
  if (previousTag && note.includes(previousTag)) return note.replace(previousTag, nextTag);
  return note ? `${note} \n${nextTag}` : nextTag;
}

export interface RevisionPayload {
  targetRole: RevisionTarget;
  revisionNote: string;
  timestampSec?: number;
  frameCoordX?: number;
  frameCoordY?: number;
}

/**
 * Body of a ROUTE_REVISION handoff. Keys are omitted (not null) when there is no pin: the server turns
 * a null into 0 and would draw a phantom pin at the top-left corner.
 */
export function buildRevisionPayload(args: {
  targetRole: RevisionTarget;
  revisionNote: string;
  pin: Pin | null;
  playheadSec: number;
  hasPlayer: boolean;
}): RevisionPayload {
  const { targetRole, revisionNote, pin, playheadSec, hasPlayer } = args;
  const payload: RevisionPayload = { targetRole, revisionNote };
  if (pin) {
    payload.timestampSec = pin.timeSec;
    payload.frameCoordX = pin.x;
    payload.frameCoordY = pin.y;
  } else if (hasPlayer && Number.isFinite(playheadSec) && playheadSec > 0) {
    payload.timestampSec = Math.round(playheadSec);
  }
  return payload;
}

/**
 * PATCH body after an upload. The media list the viewers read (`mediaFiles`) is always written, a single
 * slide can be replaced without dropping the others, the cover only ever becomes an image, and the status
 * is left alone (except IDEA -> PRODUCTION for the first cut, unless `keepStatus`).
 */
export function buildUploadPatch(args: {
  post: Pick<PostRecord, "status" | "mediaFiles" | "assetsLink" | "coverImageUrl">;
  url: string;
  isImage: boolean;
  replaceSlide?: number | null;
  keepStatus?: boolean;
}): Record<string, unknown> {
  const { post, url, isImage, replaceSlide = null, keepStatus = false } = args;
  const existing = (post.mediaFiles ?? []).filter(Boolean);
  const media =
    replaceSlide !== null && replaceSlide >= 0 && replaceSlide < existing.length
      ? existing.map((u, i) => (i === replaceSlide ? url : u))
      : [url];

  const patch: Record<string, unknown> = { assetsLink: media[0], mediaUrls: media, mediaFiles: media };

  const touchesFirstSlide = replaceSlide === null || replaceSlide === 0;
  if (isImage && touchesFirstSlide) {
    patch.coverImageUrl = url;
  } else if (!isImage && touchesFirstSlide && post.coverImageUrl) {
    const previousPrimary = post.assetsLink || existing[0];
    // A cover that was auto-set from the old cut is stale now; a custom cover is left alone.
    if (post.coverImageUrl === previousPrimary) patch.coverImageUrl = null;
  }
  if (!keepStatus && (post.status || "IDEA") === "IDEA") patch.status = "PRODUCTION";
  return patch;
}

// ─── client grid ────────────────────────────────────────────────────────

/** Posts of the active post's client, newest scheduled first (like an Instagram feed). */
export function clientGridPosts(posts: PostRecord[], active: PostRecord | null): PostRecord[] {
  if (!active) return [];
  const mine = posts.filter(
    (p) =>
      (!active.clientId && !p.clientId) ||
      p.clientId === active.clientId ||
      (Boolean(active.clientName) && p.clientName === active.clientName),
  );
  return [...mine].sort((a, b) => {
    const ta = a.scheduledAt ? new Date(a.scheduledAt).getTime() || 0 : 0;
    const tb = b.scheduledAt ? new Date(b.scheduledAt).getTime() || 0 : 0;
    if (ta !== tb) return tb - ta;
    return (a.title || "").localeCompare(b.title || "");
  });
}

/** Safe "dd MMM"-style date text from a stored date (empty when it can't be read). */
export function dateParts(raw: unknown): { year: number; month: number; day: number } | null {
  const key = dateKeyOf(raw);
  if (!key) return null;
  const [year, month, day] = key.split("-").map(Number);
  if (!year || !month || !day) return null;
  return { year, month, day };
}
