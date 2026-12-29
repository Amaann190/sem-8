import { createError } from "../middleware/errorHandler";
import { assertTransition, type TransitionTable } from "./stateMachine";

/**
 * Content post stage gates. The web app's approval studio (`pc-approval-studio/studio-logic.ts`) enforces the
 * same rules on the client; this module is what the server checks, so a direct API call cannot skip them.
 */

/** Platforms and types a calendar post may have (validated by the content routes and offered to the AI). */
export const CONTENT_PLATFORMS = ["INSTAGRAM", "FACEBOOK", "LINKEDIN", "X", "TIKTOK", "YOUTUBE", "PINTEREST", "TWITTER"];
export const CONTENT_POST_TYPES = ["POST", "REEL", "STORY", "CAROUSEL", "VIDEO", "SHORTS"];

/** Production stages before approval. A new post starts in one of these. */
export const PRE_APPROVAL = ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW"] as const;

export type ContentStatus =
  | (typeof PRE_APPROVAL)[number]
  | "ADMIN_APPROVED"
  | "SCHEDULED"
  | "SCHEDULING"
  | "PUBLISHED"
  | "POSTED"
  | "COMPLETED"
  | "CANCELLED";

/** Approved and not live yet. A side effect (such as a change on the Task Board) never pulls a post out of these. */
export const APPROVED_STATUSES: readonly string[] = ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING"];
/** Live posts: the creative is what went out, so it can no longer be swapped or sent back through the pipeline. */
export const LIVE_STATUSES: readonly string[] = ["PUBLISHED", "POSTED", "COMPLETED"];

const pre = (self: ContentStatus): ContentStatus[] => PRE_APPROVAL.filter((s) => s !== self);

/**
 * Moves `PATCH /content/:id` may make. Approval is never written by PATCH (use internal-approve / client-approve /
 * approve / batch-approve, which stamp who approved), SCHEDULED and SCHEDULING need an approved post, and a post that is
 * published, posted, completed or cancelled is final (the publishing endpoints own those).
 */
export const CONTENT_STATUS_TRANSITIONS: TransitionTable<ContentStatus> = {
  IDEA: pre("IDEA"),
  SCRIPTING: pre("SCRIPTING"),
  SHOOTING: pre("SHOOTING"),
  DESIGNING: pre("DESIGNING"),
  PRODUCTION: pre("PRODUCTION"),
  IN_REVIEW: pre("IN_REVIEW"),
  ADMIN_APPROVED: [...PRE_APPROVAL, "SCHEDULED", "PUBLISHED", "POSTED"],
  SCHEDULED: [...PRE_APPROVAL, "ADMIN_APPROVED", "SCHEDULING", "PUBLISHED", "POSTED"],
  SCHEDULING: [...PRE_APPROVAL, "SCHEDULED", "PUBLISHED", "POSTED"],
  PUBLISHED: [],
  POSTED: [],
  COMPLETED: [],
  CANCELLED: [],
};

/** Statuses a post may be approved or rejected from. */
export const APPROVABLE_FROM: readonly string[] = ["IN_REVIEW"];

/**
 * PUBLISHING RULE (the one place to change it): a post may be marked published from these statuses, and only with the
 * approvals `assertApprovals` asks for. Used by PATCH (the "Done" button) and by POST /publish.
 */
export const PUBLISHABLE_FROM: readonly string[] = APPROVED_STATUSES;

/** The stages each handoff action may start from. ROUTE_REVISION is the only one that may reopen an approved post. */
export const HANDOFF_FROM: Readonly<Record<string, readonly string[]>> = {
  TO_SHOOTING: ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION"],
  TO_PRODUCTION: ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION"],
  TO_IN_REVIEW: [...PRE_APPROVAL],
  ROUTE_REVISION: [...PRE_APPROVAL, ...APPROVED_STATUSES],
};

/** The status of the linked production task that belongs to a post's stage; null = leave the task alone. */
export function taskStatusForPost(status: unknown): string | null {
  const s = normalizeContentStatus(status);
  if (s === "IDEA") return "TODO";
  if (s === "IN_REVIEW") return "IN_REVIEW";
  if ((PRE_APPROVAL as readonly string[]).includes(s)) return "IN_PROGRESS";
  if (APPROVED_STATUSES.includes(s) || LIVE_STATUSES.includes(s)) return "COMPLETED";
  return null;
}

/** A status in plain words, for messages people read. */
export function statusName(status: unknown): string {
  const s = normalizeContentStatus(status);
  return s === "ADMIN_APPROVED" ? "approved" : s.toLowerCase().replace(/_/g, " ");
}

export function normalizeContentStatus(status: unknown): ContentStatus {
  const s = typeof status === "string" && status ? status : "IDEA";
  return s as ContentStatus;
}

interface Approvals {
  status?: string | null;
  approvalStatus?: string | null;
  internalApprovalStatus?: string | null;
}

/** Whether manager and client have both approved the post. The stage alone proves nothing: old rows may lack an approval. */
export function isFullyApproved(post: Approvals): boolean {
  return post.approvalStatus === "APPROVED" && post.internalApprovalStatus === "APPROVED";
}

/** 409 unless manager and client have both approved the post. Scheduling and publishing ask for the same approvals. */
function assertApprovals(post: Approvals, doing: string): void {
  if (!isFullyApproved(post)) {
    throw createError(`Approve the post (manager and client) before ${doing} it`, 409, "INVALID_STATE", "status");
  }
}

/** 409 unless the post may be marked published now. */
export function assertPublishable(post: Approvals): void {
  const from = normalizeContentStatus(post.status);
  if (!PUBLISHABLE_FROM.includes(from)) {
    throw createError(
      LIVE_STATUSES.includes(from)
        ? `This post is already ${statusName(from)}`
        : `This post is ${statusName(from)}; it must be approved or scheduled before it can be marked published`,
      409,
      "INVALID_TRANSITION",
      "status",
      { from, to: "PUBLISHED", allowedFrom: [...PUBLISHABLE_FROM] },
    );
  }
  assertApprovals(post, "publishing");
}

/** 409 unless the final file may be recorded now: after approval and before the post is live. */
export function assertFinalUpload(status: unknown): void {
  const from = normalizeContentStatus(status);
  if (APPROVED_STATUSES.includes(from)) return;
  throw createError(
    LIVE_STATUSES.includes(from)
      ? "This post is already published, so its final file cannot be replaced"
      : `This post is ${statusName(from)}; the final file is recorded once the post is approved`,
    409,
    "INVALID_TRANSITION",
    "status",
    { from, allowedFrom: [...APPROVED_STATUSES] },
  );
}

/** 409 unless a handoff action may start from the post's stage. */
export function assertHandoff(action: string, status: unknown): void {
  const from = normalizeContentStatus(status);
  const allowed = HANDOFF_FROM[action] ?? [];
  if (allowed.includes(from)) return;
  const locked = LIVE_STATUSES.includes(from) || from === "CANCELLED";
  throw createError(
    locked
      ? `This post is ${statusName(from)}, so it cannot be sent back into production`
      : `This post is ${statusName(from)}; send it back with a revision request instead`,
    409,
    "INVALID_TRANSITION",
    "status",
    { from, action, allowedFrom: [...allowed] },
  );
}

/** 409 unless a new post starts in a production stage: approvals and publishing are recorded by their own actions. */
export function assertStartStatus(status: unknown): void {
  const to = normalizeContentStatus(status);
  if ((PRE_APPROVAL as readonly string[]).includes(to)) return;
  throw createError(`A new post cannot start as ${statusName(to)}; create it and send it for review`, 409, "INVALID_TRANSITION", "status", {
    from: null,
    to,
    allowed: [...PRE_APPROVAL],
  });
}

/** 409 `INVALID_TRANSITION` unless a PATCH may move a post `from -> to`. Same status is a no-op. */
export function assertContentStatusChange(
  from: unknown,
  to: string,
  post: { approvalStatus?: string | null; internalApprovalStatus?: string | null; scheduledAt?: string | null },
  next: { scheduledAt?: string | null } = {},
): void {
  const current = normalizeContentStatus(from);
  if (current === to) return;
  if (to === "ADMIN_APPROVED") {
    throw createError(
      "A post is approved with the approval actions (internal-approve / client-approve / approve), not by editing its status",
      409,
      "INVALID_TRANSITION",
      "status",
      { from: current, to },
    );
  }
  if (to === "PUBLISHED" || to === "POSTED") {
    assertPublishable({ ...post, status: current });
    return;
  }
  assertTransition(CONTENT_STATUS_TRANSITIONS, current, to as ContentStatus, "content post");

  if (to === "SCHEDULED" || to === "SCHEDULING") {
    assertApprovals(post, "scheduling");
    const scheduledAt = next.scheduledAt !== undefined ? next.scheduledAt : post.scheduledAt;
    if (!scheduledAt) {
      throw createError("Set a scheduled date before scheduling the post", 409, "INVALID_STATE", "scheduledAt");
    }
  }
}

/** 409 unless the post is in a status it may be approved from. */
export function assertApprovable(status: unknown, action: string): void {
  const current = normalizeContentStatus(status);
  if (APPROVABLE_FROM.includes(current)) return;
  throw createError(
    `A ${current} post cannot be ${action}: approval opens once the post is IN_REVIEW`,
    409,
    "INVALID_TRANSITION",
    "status",
    { from: current, allowedFrom: [...APPROVABLE_FROM], action },
  );
}
