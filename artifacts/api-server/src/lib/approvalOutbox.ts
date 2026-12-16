import { db } from "@workspace/db";
import { contentIdeasTable, tasksTable, usersTable, workflowOutboxTable } from "@workspace/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { applyIdeaReview, type DbTx } from "./ideationReview";

/** Every entity type the approval centre knows about (the UI filter lists the same names). */
export const KNOWN_APPROVAL_ENTITY_TYPES = [
  "IDEATION",
  "CREATIVE",
  "CLIENT_CONTENT",
  "LEAVE",
  "ATTENDANCE",
  "EXPENSE",
  "PURCHASE_ORDER",
  "DOCUMENT",
  "TASK",
] as const;

/**
 * Entity types for which an approval request can be created and for which a decision is applied to the entity
 * (review 5.2-7). The other types have their own approval flows (leave, content, purchase orders, ...) and no
 * consumer here, so requests for them are refused instead of silently doing nothing.
 */
export const APPROVAL_ENTITY_TYPES_WITH_CONSUMER = ["IDEATION", "TASK"] as const;

export type ApprovalDecision = "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";

export function hasApprovalConsumer(entityType: string): boolean {
  return (APPROVAL_ENTITY_TYPES_WITH_CONSUMER as readonly string[]).includes(entityType);
}

/** 404 unless the entity the request points at exists (and is not soft-deleted). */
export async function assertApprovalEntityExists(entityType: string, entityId: string): Promise<void> {
  if (entityType === "IDEATION") {
    const [row] = await db.select({ id: contentIdeasTable.id }).from(contentIdeasTable).where(eq(contentIdeasTable.id, entityId)).limit(1);
    if (!row) throw createError("Idea not found for this approval request", 404, "ENTITY_NOT_FOUND", "entityId");
    return;
  }
  if (entityType === "TASK") {
    const [row] = await db
      .select({ id: tasksTable.id })
      .from(tasksTable)
      .where(and(eq(tasksTable.id, entityId), isNull(tasksTable.deletedAt)))
      .limit(1);
    if (!row) throw createError("Task not found for this approval request", 404, "ENTITY_NOT_FOUND", "entityId");
    return;
  }
  throw createError(`Approval requests for ${entityType} are not supported`, 400, "UNSUPPORTED_ENTITY_TYPE", "entityType");
}

export async function assertActiveUser(userId: string, field: string): Promise<void> {
  const [u] = await db
    .select({ id: usersTable.id, isActive: usersTable.isActive })
    .from(usersTable)
    .where(and(eq(usersTable.id, userId), isNull(usersTable.deletedAt)))
    .limit(1);
  if (!u || u.isActive === false) throw createError(`${field} must be an active user`, 400, "INVALID_USER", field);
}

/**
 * Small in-process outbox consumer. Called in the same transaction as the decision, with the outbox row that the
 * decision just wrote: it applies the decision to the entity and marks the row PROCESSED. Entity types without a
 * consumer leave the row PENDING with a `lastError` note, so nothing is reported as applied when it was not.
 * Any failure (for example an idea that is no longer reviewable) throws and rolls the whole decision back.
 */
export async function consumeApprovalOutbox(tx: DbTx, outboxId: string): Promise<{ applied: boolean }> {
  const [row] = await tx.select().from(workflowOutboxTable).where(eq(workflowOutboxTable.id, outboxId)).limit(1).for("update");
  if (!row || row.status === "PROCESSED") return { applied: false };

  const payload = (row.payload ?? {}) as { decision?: ApprovalDecision; actorId?: string; comment?: string | null };
  const decision = payload.decision;
  const actorId = payload.actorId;
  if (!decision || !actorId) {
    await tx
      .update(workflowOutboxTable)
      .set({ status: "FAILED", attempts: sql`${workflowOutboxTable.attempts} + 1`, lastError: "Outbox payload has no decision or actor" })
      .where(eq(workflowOutboxTable.id, row.id));
    return { applied: false };
  }

  if (row.entityType === "IDEATION") {
    const action = decision; // APPROVED | REJECTED | CHANGES_REQUESTED are also the review actions
    await applyIdeaReview(tx, row.entityId, {
      action,
      actorId,
      comment: payload.comment || (decision === "REJECTED" ? "Rejected via the Approval Centre" : null),
    });
  } else if (row.entityType === "TASK") {
    const [task] = await tx.select().from(tasksTable).where(eq(tasksTable.id, row.entityId)).limit(1).for("update");
    if (!task || task.deletedAt) throw createError("Task not found", 404, "ENTITY_NOT_FOUND");
    if (task.approvalStatus !== "PENDING") {
      throw createError(`Task approval is already ${task.approvalStatus ?? "not requested"}`, 409, "INVALID_TRANSITION", "status");
    }
    if (decision === "APPROVED") {
      await tx
        .update(tasksTable)
        .set({ approvalStatus: "APPROVED", approvedBy: actorId, approvedAt: new Date(), rejectionReason: null, updatedAt: new Date(), updatedBy: actorId })
        .where(eq(tasksTable.id, task.id));
    } else if (decision === "REJECTED") {
      await tx
        .update(tasksTable)
        .set({
          approvalStatus: "REJECTED",
          approvedBy: actorId,
          approvedAt: new Date(),
          rejectionReason: payload.comment || "Rejected via the Approval Centre",
          updatedAt: new Date(),
          updatedBy: actorId,
        })
        .where(eq(tasksTable.id, task.id));
    } else {
      // Changes requested: the task stays PENDING for the requester to rework; the reviewer's note travels with it.
      await tx
        .update(tasksTable)
        .set({ rejectionReason: payload.comment || "Changes requested", updatedAt: new Date(), updatedBy: actorId })
        .where(eq(tasksTable.id, task.id));
    }
  } else {
    await tx
      .update(workflowOutboxTable)
      .set({ attempts: sql`${workflowOutboxTable.attempts} + 1`, lastError: `No consumer for entity type ${row.entityType}` })
      .where(eq(workflowOutboxTable.id, row.id));
    return { applied: false };
  }

  await tx
    .update(workflowOutboxTable)
    .set({ status: "PROCESSED", processedAt: new Date(), attempts: sql`${workflowOutboxTable.attempts} + 1`, lastError: null })
    .where(eq(workflowOutboxTable.id, row.id));
  return { applied: true };
}
