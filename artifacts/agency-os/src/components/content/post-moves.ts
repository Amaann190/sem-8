/**
 * Which moves a content post may make next (pure, no React). It mirrors the server's rules in
 * `api-server/src/lib/contentStages.ts`, so the screens never offer an action the server refuses; the server still
 * decides. Tested in tests/unit/content-post-moves.test.ts, which compares the two.
 */
import { getStatusConfig, type PostRecord } from "./content-constants";

/** Stages before approval: a new post starts in one of these. */
export const PRODUCTION_STAGES = ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW"] as const;
const APPROVED = ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING"];
const LIVE = ["PUBLISHED", "POSTED", "COMPLETED"];

type PostState = Pick<PostRecord, "status" | "approvalStatus" | "internalApprovalStatus" | "scheduledAt"> & { clientApprovalStatus?: string | null };

export interface Gate {
  ok: boolean;
  reason?: string;
}

const statusOf = (post: Pick<PostRecord, "status">) => post.status || "IDEA";
const nameOf = (status: string) => getStatusConfig(status).label;
const OK: Gate = { ok: true };

/** Approved, scheduled or being scheduled, but not live yet. */
export const isApprovedPost = (status: string | null | undefined) => APPROVED.includes(status || "");
export const isLivePost = (status: string | null | undefined) => LIVE.includes(status || "");

/** Both approvals must be recorded; the status alone proves nothing, because old posts may lack one. */
function approvalsGate(post: PostState, doing: string): Gate {
  return post.approvalStatus === "APPROVED" && post.internalApprovalStatus === "APPROVED"
    ? OK
    : { ok: false, reason: `Approve the post (manager and client) before ${doing} it.` };
}

/** May the post be marked published? The same rule for the Done button and for submitting the live URL. */
export function publishGate(post: PostState): Gate {
  const status = statusOf(post);
  if (LIVE.includes(status)) return { ok: false, reason: `This post is already ${nameOf(status)}.` };
  if (!APPROVED.includes(status)) return { ok: false, reason: `This post is ${nameOf(status)}. It can be published once it is approved.` };
  return approvalsGate(post, "publishing");
}

/** Live URL and proof: recorded when publishing, and still correctable until the publication is verified. */
export function evidenceGate(post: PostState & { finalUploadStatus?: string | null }): Gate {
  const status = statusOf(post);
  if (status === "PUBLISHED" || status === "POSTED") return OK;
  const gate = publishGate(post);
  if (!gate.ok) return gate;
  return post.finalUploadStatus === "UPLOADED" ? OK : { ok: false, reason: "Record the final asset first." };
}

/** The final file is recorded after approval and before the post is live. */
export function finalUploadGate(post: Pick<PostRecord, "status">): Gate {
  const status = statusOf(post);
  if (APPROVED.includes(status)) return OK;
  return LIVE.includes(status)
    ? { ok: false, reason: "This post is already published, so its final file cannot be replaced." }
    : { ok: false, reason: `This post is ${nameOf(status)}. The final file is recorded once it is approved.` };
}

/** The creative of a live post is what went out, so it stays. */
export function creativeGate(post: Pick<PostRecord, "status"> | null | undefined): Gate {
  return post && isLivePost(post.status) ? { ok: false, reason: "This post is already published, so its creative cannot be replaced." } : OK;
}

/** True when replacing the creative, caption or client takes an approval back and sends the post to review. */
export function editWithdrawsApproval(post: PostState): boolean {
  const status = statusOf(post);
  return APPROVED.includes(status) || (status === "IN_REVIEW" && [post.internalApprovalStatus, post.approvalStatus, post.clientApprovalStatus].includes("APPROVED"));
}

/** A revision request may reopen everything that is not live or cancelled. */
export function revisionGate(post: Pick<PostRecord, "status">): Gate {
  const status = statusOf(post);
  return LIVE.includes(status) || status === "CANCELLED"
    ? { ok: false, reason: `This post is ${nameOf(status)}, so it cannot be sent back into production.` }
    : OK;
}

/** Statuses the post form offers: the current one and every move the server accepts. `null` = a new post. */
export function statusChoices(post: PostState | null): string[] {
  if (!post) return [...PRODUCTION_STAGES];
  const status = statusOf(post);
  const production: string[] = [...PRODUCTION_STAGES];
  if (production.includes(status)) return production;
  const published = publishGate(post).ok ? ["PUBLISHED", "POSTED"] : [];
  const maySchedule = approvalsGate(post, "scheduling").ok && Boolean(post.scheduledAt);
  if (status === "SCHEDULED") return [...production, status, ...(maySchedule ? ["SCHEDULING"] : []), ...published];
  if (APPROVED.includes(status)) return [...production, status, ...(maySchedule ? ["SCHEDULED"] : []), ...published];
  return [status];
}
