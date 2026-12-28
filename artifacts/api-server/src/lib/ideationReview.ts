import { db } from "@workspace/db";
import {
  approvalRequestsTable,
  contentIdeasTable,
  contentPostsTable,
  ideaReferencesTable,
  projectsTable,
  tasksTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { assertTransition, type TransitionTable } from "./stateMachine";

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const IDEA_STATUSES = [
  "DRAFT",
  "SUBMITTED_FOR_REVIEW",
  "UNDER_REVIEW",
  "CHANGES_REQUESTED",
  "RESUBMITTED",
  "APPROVED",
  "REJECTED",
  "READY_FOR_PRODUCTION",
] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** Review 5.2-8: the only moves an idea may make (submit, review, reopen). */
export const IDEA_TRANSITIONS: TransitionTable<IdeaStatus> = {
  DRAFT: ["SUBMITTED_FOR_REVIEW"],
  SUBMITTED_FOR_REVIEW: ["UNDER_REVIEW", "APPROVED", "READY_FOR_PRODUCTION", "REJECTED", "CHANGES_REQUESTED"],
  UNDER_REVIEW: ["APPROVED", "READY_FOR_PRODUCTION", "REJECTED", "CHANGES_REQUESTED"],
  RESUBMITTED: ["UNDER_REVIEW", "APPROVED", "READY_FOR_PRODUCTION", "REJECTED", "CHANGES_REQUESTED"],
  CHANGES_REQUESTED: ["RESUBMITTED"],
  APPROVED: ["READY_FOR_PRODUCTION", "CHANGES_REQUESTED"],
  READY_FOR_PRODUCTION: ["CHANGES_REQUESTED"],
  REJECTED: ["CHANGES_REQUESTED"],
};

/** Statuses in which the content fields of an idea may still be edited. */
export const IDEA_EDITABLE_STATUSES: readonly string[] = ["DRAFT", "CHANGES_REQUESTED"];
/** Statuses in which a reviewer may decide. */
export const IDEA_REVIEWABLE_STATUSES: readonly string[] = ["SUBMITTED_FOR_REVIEW", "UNDER_REVIEW", "RESUBMITTED"];
export const IDEA_REOPENABLE_STATUSES: readonly string[] = ["APPROVED", "READY_FOR_PRODUCTION", "REJECTED"];

export const REVIEW_ACTIONS = ["UNDER_REVIEW", "CHANGES_REQUESTED", "APPROVED", "REJECTED", "REOPEN"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const CONTENT_TYPES = ["REEL", "STATIC_POST", "CAROUSEL", "STORY", "AD", "OTHER"] as const;
export const COMPLEXITIES = ["LOW", "MEDIUM", "HIGH"] as const;

const CLOSED_PROJECT_STATUSES = ["COMPLETED", "CANCELLED", "ARCHIVED"];

export interface ReviewOptions {
  action: ReviewAction;
  comment?: string | null;
  actorId: string;
  promoteToProduction?: boolean;
}

/**
 * Applies a review action to an idea inside the caller's transaction. The idea row is locked (`FOR UPDATE`) and
 * re-read here, so two concurrent approvals serialise: the second one sees `READY_FOR_PRODUCTION` and fails the
 * transition check instead of creating a second content post and task (review 5.2-8). Any still-open approval
 * request for the idea is closed with the matching decision, so approval-centre rows never stay PENDING after a
 * review done from the ideation screen (review 5.2-7).
 */
export async function applyIdeaReview(tx: DbTx, ideaId: string, opts: ReviewOptions) {
  const { action, actorId } = opts;
  const comment = opts.comment == null ? "" : String(opts.comment);
  const promote = opts.promoteToProduction !== false;

  const [idea] = await tx.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1).for("update");
  if (!idea) throw createError("Idea not found", 404);

  if ((action === "APPROVED" || action === "REJECTED") && (idea.assignedIdeatorId === actorId || idea.createdBy === actorId)) {
    throw createError("Forbidden: Ideators cannot approve or reject their own ideas", 403);
  }
  if (action === "REJECTED" && !comment.trim()) {
    throw createError("A rejection reason is required", 400);
  }
  if (action === "REOPEN") {
    if (!comment.trim()) throw createError("A recorded reason is required to reopen an approved idea", 400);
    if (!IDEA_REOPENABLE_STATUSES.includes(idea.status)) {
      throw createError(`Cannot reopen an idea in status ${idea.status}`, 409, "INVALID_TRANSITION", "status");
    }
  }

  let nextStatus: IdeaStatus;
  if (action === "REOPEN") nextStatus = "CHANGES_REQUESTED";
  else if (action === "APPROVED" && promote) nextStatus = "READY_FOR_PRODUCTION";
  else nextStatus = action;

  // Same-status moves are no-ops in the table, but a review needs a real decision from a reviewable state.
  if (action !== "REOPEN" && !IDEA_REVIEWABLE_STATUSES.includes(idea.status)) {
    throw createError(
      `Cannot ${action === "UNDER_REVIEW" ? "start review of" : "decide"} an idea in status ${idea.status}`,
      409,
      "INVALID_TRANSITION",
      "status",
      { from: idea.status, to: nextStatus },
    );
  }
  assertTransition(IDEA_TRANSITIONS, idea.status as IdeaStatus, nextStatus, "idea");

  // Calendar posts have no STATIC_POST / AD / OTHER type: those become a plain POST (the format keeps the idea's type).
  const postContentType = ["STATIC_POST", "AD", "OTHER"].includes(idea.contentType) ? "POST" : idea.contentType;

  let linkedContentPostId = idea.linkedContentPostId;
  let linkedTaskId = idea.linkedTaskId;

  if (action === "APPROVED" && promote && !linkedContentPostId) {
    const refs = await tx.select().from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, idea.id));
    const [post] = await tx
      .insert(contentPostsTable)
      .values({
        title: idea.title,
        clientId: idea.clientId,
        contentType: postContentType,
        format: idea.contentType,
        ideaId: idea.id,
        status: "SCRIPTING",
        approvalStatus: "PENDING",
        internalApprovalStatus: "PENDING",
        caption: idea.captionDirection || "",
        ideation: idea.mainConcept || "",
        conceptHook: idea.hook || "",
        script: idea.outline || "",
        scheduledAt: idea.proposedDate || null,
        ideationAssignedTo: idea.assignedIdeatorId,
        referenceLinks: refs.map((r) => ({
          id: r.id,
          title: r.title || r.type,
          url: r.url || r.fileUrl || "",
          platform: r.type,
          timestampNote: r.notes || "",
          whatToCopy: "FULL_STYLE",
        })),
      })
      .returning();
    linkedContentPostId = post.id;

    // Deterministic pick: open projects first, then the oldest, then by id.
    const [clientProject] = await tx
      .select({ id: projectsTable.id })
      .from(projectsTable)
      .where(and(eq(projectsTable.clientId, idea.clientId), isNull(projectsTable.deletedAt)))
      .orderBy(
        sql`CASE WHEN ${projectsTable.status} IN (${sql.join(CLOSED_PROJECT_STATUSES.map((s) => sql`${s}`), sql`, `)}) THEN 1 ELSE 0 END`,
        asc(projectsTable.createdAt),
        asc(projectsTable.id),
      )
      .limit(1);

    const [task] = await tx
      .insert(tasksTable)
      .values({
        title: `[Produce ${idea.contentType}] ${idea.title}`,
        projectId: clientProject?.id ?? null,
        status: "TODO",
        priority: idea.complexity === "HIGH" ? "HIGH" : "MEDIUM",
        dueDate: idea.proposedDate ? new Date(idea.proposedDate) : null,
        description: `Promoted from Approved Idea: ${idea.mainConcept || ""}\n\nCreative Direction: ${idea.creativeDirection || "N/A"}`,
        createdBy: actorId,
      })
      .returning();
    linkedTaskId = task.id;
    // Without this link, assigning the post later creates a second production task.
    await tx.update(contentPostsTable).set({ linkedTaskId: task.id }).where(eq(contentPostsTable.id, post.id));
  }

  const [updated] = await tx
    .update(contentIdeasTable)
    .set({
      status: nextStatus,
      reviewerId: idea.reviewerId || actorId,
      reviewerComments: comment ? comment : idea.reviewerComments,
      rejectionReason: action === "REJECTED" ? comment : idea.rejectionReason,
      reopenReason: action === "REOPEN" ? comment : idea.reopenReason,
      approvedAt: action === "APPROVED" ? new Date() : action === "REOPEN" ? null : idea.approvedAt,
      approvedBy: action === "APPROVED" ? actorId : action === "REOPEN" ? null : idea.approvedBy,
      linkedContentPostId,
      linkedTaskId,
      version: sql`${contentIdeasTable.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(contentIdeasTable.id, ideaId))
    .returning();

  // The change is applied right here, so the event is born PROCESSED (nothing is left for a later consumer).
  await tx.insert(workflowOutboxTable).values({
    eventType: `IDEATION_${nextStatus}`,
    entityType: "IDEATION",
    entityId: idea.id,
    payload: { ideaId: idea.id, action, nextStatus, actorId, linkedContentPostId },
    status: "PROCESSED",
    processedAt: new Date(),
    idempotencyKey: `outbox_ideation_rev:${idea.id}:v${updated.version}`,
  });

  const closing =
    action === "APPROVED" ? "APPROVED" : action === "REJECTED" ? "REJECTED" : action === "CHANGES_REQUESTED" ? "CHANGES_REQUESTED" : null;
  if (closing) {
    await tx
      .update(approvalRequestsTable)
      .set({
        status: closing,
        decisionComment: comment ? comment : null,
        decidedBy: actorId,
        decidedAt: new Date(),
        version: sql`${approvalRequestsTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(approvalRequestsTable.entityType, "IDEATION"),
          eq(approvalRequestsTable.entityId, idea.id),
          eq(approvalRequestsTable.status, "PENDING"),
        ),
      );
  }

  return { idea: updated, previousStatus: idea.status, ideatorId: idea.assignedIdeatorId, title: idea.title };
}
