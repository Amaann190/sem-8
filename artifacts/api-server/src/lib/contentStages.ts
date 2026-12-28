import { createError } from "../middleware/errorHandler";
import { assertTransition, type TransitionTable } from "./stateMachine";

/**
 * Content post stage gates. The web app's approval studio (`pc-approval-studio/studio-logic.ts`) enforces the
 * same rules on the client; this module is what the server checks, so a direct API call cannot skip them.
 */

/** Platforms and types a calendar post may have (validated by the content routes and offered to the AI). */
export const CONTENT_PLATFORMS = ["INSTAGRAM", "FACEBOOK", "LINKEDIN", "X", "TIKTOK", "YOUTUBE", "PINTEREST", "TWITTER"];
export const CONTENT_POST_TYPES = ["POST", "REEL", "STORY", "CAROUSEL", "VIDEO", "SHORTS"];

/** Production stages before approval. */
const PRE_APPROVAL = ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW"] as const;

export type ContentStatus =
  | (typeof PRE_APPROVAL)[number]
  | "ADMIN_APPROVED"
  | "SCHEDULED"
  | "SCHEDULING"
  | "PUBLISHED"
  | "POSTED"
  | "COMPLETED"
  | "CANCELLED";

const pre = (self: ContentStatus): ContentStatus[] => PRE_APPROVAL.filter((s) => s !== self);

/**
 * Moves `PATCH /content/:id` may make. Approval is never written by PATCH (use internal-approve / client-approve /
 * approve / batch-approve, which stamp who approved), SCHEDULED needs an approved post, and a post that is
 * published, posted, completed or cancelled is final (the publishing endpoints own those).
 */
export const CONTENT_STATUS_TRANSITIONS: TransitionTable<ContentStatus> = {
  IDEA: pre("IDEA"),
  SCRIPTING: pre("SCRIPTING"),
  SHOOTING: pre("SHOOTING"),
  DESIGNING: pre("DESIGNING"),
  PRODUCTION: pre("PRODUCTION"),
  IN_REVIEW: pre("IN_REVIEW"),
  ADMIN_APPROVED: [...PRE_APPROVAL, "SCHEDULED"],
  SCHEDULED: [...PRE_APPROVAL, "ADMIN_APPROVED", "SCHEDULING", "PUBLISHED", "POSTED"],
  SCHEDULING: ["SCHEDULED", "PUBLISHED", "POSTED"],
  PUBLISHED: [],
  POSTED: [],
  COMPLETED: [],
  CANCELLED: [],
};

/** Statuses a post may be approved from (internal-approve, batch-approve). */
export const APPROVABLE_FROM: readonly string[] = ["IN_REVIEW"];

/** Statuses from which the assigned publisher may mark a post PUBLISHED / POSTED. */
export const PUBLISHER_MAY_MARK_FROM: readonly string[] = ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING"];

export function normalizeContentStatus(status: unknown): ContentStatus {
  const s = typeof status === "string" && status ? status : "IDEA";
  return s as ContentStatus;
}

/** 409 `INVALID_TRANSITION` unless a PATCH may move a post `from -> to`. Same status is a no-op. */
export function assertContentStatusChange(
  from: unknown,
  to: string,
  post: { approvalStatus?: string | null; internalApprovalStatus?: string | null; scheduledAt?: string | null },
  next: { scheduledAt?: string | null } = {},
  isPublisherMark = false,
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
  if (isPublisherMark && !PUBLISHER_MAY_MARK_FROM.includes(current)) {
    throw createError(
      `A ${current} post cannot be marked ${to}; it must be approved or scheduled first`,
      409,
      "INVALID_TRANSITION",
      "status",
      { from: current, to, allowed: [...PUBLISHER_MAY_MARK_FROM] },
    );
  }
  assertTransition(CONTENT_STATUS_TRANSITIONS, current, to as ContentStatus, "content post");

  if (to === "SCHEDULED") {
    const clientApproved = post.approvalStatus === "APPROVED" || current === "ADMIN_APPROVED";
    if (!clientApproved || post.internalApprovalStatus !== "APPROVED") {
      throw createError("Approve the post (manager and client) before scheduling it", 409, "INVALID_STATE", "status");
    }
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
