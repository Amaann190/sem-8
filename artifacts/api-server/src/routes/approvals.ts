import { Router } from "express";
import { db } from "@workspace/db";
import {
  approvalRequestsTable,
  workflowOutboxTable,
  usersTable,
  leaveRequestsTable,
} from "@workspace/db/schema";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { hasPermission, requirePermission } from "../middleware/auth";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { logger } from "../lib/logger";
import {
  KNOWN_APPROVAL_ENTITY_TYPES,
  assertActiveUser,
  assertApprovalEntityExists,
  consumeApprovalOutbox,
} from "../lib/approvalOutbox";
import { validateBody } from "../middleware/validate";
import { CreateApprovalBody, DecideApprovalBody, DelegateApprovalBody } from "@workspace/api-zod";

const router = Router();

/**
 * A request addressed to a named approver (or delegated to someone) can only be decided by that person; the
 * root account may always step in. A request with no approver is open to any user holding `approvals.approve`.
 */
function assertIsAssignedApprover(
  row: { approverId: string | null; delegatedToId: string | null },
  actorId: string,
  isSuperAdmin: boolean,
) {
  const assigned = [row.approverId, row.delegatedToId].filter((v): v is string => Boolean(v));
  if (assigned.length === 0 || isSuperAdmin || assigned.includes(actorId)) return;
  throw createError("Forbidden: this request is assigned to another approver", 403, "NOT_ASSIGNED_APPROVER");
}

// GET /api/approvals — Centralized Approval Centre feed
router.get("/", requirePermission("approvals.view"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const userRole = (req as any).userRole;
  const { status, entityType } = req.query as Record<string, string>;

  const conditions = [];
  if (status && status !== "ALL") {
    conditions.push(eq(approvalRequestsTable.status, status));
  }
  if (entityType && entityType !== "ALL") {
    conditions.push(eq(approvalRequestsTable.entityType, entityType));
  }
  if (userRole === "EMPLOYEE") {
    conditions.push(
      or(
        eq(approvalRequestsTable.requesterId, userId),
        eq(approvalRequestsTable.approverId, userId),
        eq(approvalRequestsTable.delegatedToId, userId),
      )!,
    );
  }

  const [rows, allUsers, pendingLeaves] = await Promise.all([
    db
      .select()
      .from(approvalRequestsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(approvalRequestsTable.createdAt)),
    db.select({ id: usersTable.id, name: usersTable.name, email: usersTable.email }).from(usersTable),
    // Also surface legacy pending leaves not yet mirrored in approval_requests
    db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.status, "PENDING")),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  // `canDecide` tells the web app when to show the buttons: the same rules the decision routes apply.
  const isSuperAdmin = String((req as any).userSystemRole || "").toUpperCase() === "SUPER_ADMIN";
  const mayDecide = (r: { requesterId: string; status: string; approverId: string | null; delegatedToId: string | null }) =>
    r.status === "PENDING" &&
    r.requesterId !== userId &&
    hasPermission(req, "approvals.approve") &&
    (isSuperAdmin || (!r.approverId && !r.delegatedToId) || r.approverId === userId || r.delegatedToId === userId);
  const mirroredLeaveIds = new Set(
    rows.filter((r) => r.entityType === "LEAVE").map((r) => r.entityId),
  );

  const items = rows.map((r) => ({
    ...r,
    requesterName: userMap.get(r.requesterId)?.name ?? "Unknown",
    approverName: r.approverId ? (userMap.get(r.approverId)?.name ?? "Unassigned") : "Any Manager",
    delegatedToName: r.delegatedToId ? (userMap.get(r.delegatedToId)?.name ?? null) : null,
    decidedByName: r.decidedBy ? (userMap.get(r.decidedBy)?.name ?? null) : null,
    canDecide: mayDecide(r),
  }));

  if ((!entityType || entityType === "ALL" || entityType === "LEAVE") && (!status || status === "ALL" || status === "PENDING")) {
    for (const lv of pendingLeaves) {
      if (mirroredLeaveIds.has(lv.id)) continue;
      if (userRole === "EMPLOYEE" && lv.userId !== userId) continue;
      items.push({
        id: lv.id,
        entityType: "LEAVE",
        entityId: lv.id,
        title: `${lv.type} Leave (${lv.startDate} to ${lv.endDate})`,
        requesterId: lv.userId,
        approverId: null,
        delegatedToId: null,
        status: lv.status,
        decisionComment: lv.reason ?? null,
        decidedBy: lv.reviewedBy ?? null,
        decidedAt: null,
        dueDate: lv.startDate,
        version: 1,
        idempotencyKey: null,
        metadata: { legacyLeave: true, startDate: lv.startDate, endDate: lv.endDate, leaveType: lv.type },
        createdAt: lv.createdAt ?? new Date(),
        updatedAt: lv.createdAt ?? new Date(),
        requesterName: userMap.get(lv.userId)?.name ?? "Unknown",
        approverName: "Manager",
        delegatedToName: null,
        decidedByName: null,
        canDecide: lv.userId !== userId && hasPermission(req, "leave.approve"),
      });
    }
  }

  return res.json(items);
}));

// POST /api/approvals — Create an approval request (idempotent via idempotencyKey)
router.post("/", requirePermission("approvals.view"), validateBody(CreateApprovalBody), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;
  const { entityType, entityId, title, approverId, dueDate, idempotencyKey, metadata } = req.body ?? {};

  if (!entityType || !entityId || !title) {
    throw createError("entityType, entityId, and title are required", 400);
  }
  if (!(KNOWN_APPROVAL_ENTITY_TYPES as readonly string[]).includes(String(entityType))) {
    throw createError(`entityType must be one of: ${KNOWN_APPROVAL_ENTITY_TYPES.join(", ")}`, 400, "INVALID_VALUE", "entityType");
  }
  if (!isValidUUID(String(entityId))) throw createError("entityId must be a valid ID", 400, "INVALID_VALUE", "entityId");
  if (String(title).trim().length === 0 || String(title).length > 200) {
    throw createError("title must be 1 to 200 characters", 400, "INVALID_VALUE", "title");
  }
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate))) {
    throw createError("dueDate must be YYYY-MM-DD", 400, "INVALID_VALUE", "dueDate");
  }

  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(approvalRequestsTable)
      .where(eq(approvalRequestsTable.idempotencyKey, String(idempotencyKey)))
      .limit(1);
    if (existing) {
      // A key belongs to the request's own requester: another user must not read it back.
      if (existing.requesterId !== requesterId) throw createError("Idempotency key already used", 409, "IDEMPOTENCY_CONFLICT");
      return res.status(200).json(existing);
    }
  }

  if (approverId && approverId === requesterId) {
    throw createError("Forbidden: Self-approval is not permitted", 403);
  }
  if (approverId) {
    if (!isValidUUID(String(approverId))) throw createError("approverId must be a valid ID", 400, "INVALID_VALUE", "approverId");
    await assertActiveUser(String(approverId), "approverId");
  }
  // 404 for a missing entity, 400 for a type that has no consumer here.
  await assertApprovalEntityExists(String(entityType), String(entityId));

  const [created] = await db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: approvalRequestsTable.id })
      .from(approvalRequestsTable)
      .where(
        and(
          eq(approvalRequestsTable.entityType, String(entityType)),
          eq(approvalRequestsTable.entityId, String(entityId)),
          eq(approvalRequestsTable.status, "PENDING"),
        ),
      )
      .limit(1);
    if (open) throw createError("This item already has a pending approval request", 409, "DUPLICATE_REQUEST");

    const [row] = await tx
      .insert(approvalRequestsTable)
      .values({
        entityType: String(entityType),
        entityId: String(entityId),
        title: String(title),
        requesterId,
        approverId: approverId || null,
        dueDate: dueDate || null,
        idempotencyKey: idempotencyKey ? String(idempotencyKey) : null,
        metadata: metadata && typeof metadata === "object" ? metadata : {},
      })
      .returning();

    await tx.insert(workflowOutboxTable).values({
      eventType: "APPROVAL_REQUESTED",
      entityType: row.entityType,
      entityId: row.entityId,
      payload: { approvalId: row.id, requesterId, approverId: row.approverId },
      // Informational event: the approver is notified right after this transaction, nothing else consumes it.
      status: "PROCESSED",
      processedAt: new Date(),
      idempotencyKey: `approval_req:${row.id}`,
    });

    return [row];
  });

  if (created.approverId && created.approverId !== requesterId) {
    NotificationService.createNotification({
      userId: created.approverId,
      title: `Approval Requested: ${created.title}`,
      message: `You have a pending ${created.entityType} approval request.`,
      type: "APPROVAL",
      priority: "HIGH",
      referenceId: created.id,
      referenceType: created.entityType,
      actionUrl: "/approvals",
    }).catch((err) => logger.warn({ err, approvalId: created.id }, "approval request notification failed"));
  }

  return res.status(201).json(created);
}));

// POST /api/approvals/:id/decide — Optimistic-concurrency & self-approval-safe decision endpoint
router.post("/:id/decide", requirePermission("approvals.approve"), validateBody(DecideApprovalBody), asyncHandler(async (req, res) => {
  const approvalId = req.params.id as string;
  if (!isValidUUID(approvalId)) throw createError("Invalid approval ID format", 400);

  const actorId = (req as any).userId;
  const isSuperAdmin = String((req as any).userSystemRole || "").toUpperCase() === "SUPER_ADMIN";
  const { decision, comment, expectedVersion, idempotencyKey } = req.body ?? {};
  const validDecisions = ["APPROVED", "REJECTED", "CHANGES_REQUESTED"];
  if (!validDecisions.includes(decision)) {
    throw createError(`Invalid decision. Must be one of: ${validDecisions.join(", ")}`, 400);
  }

  if (idempotencyKey) {
    const [priorEvent] = await db
      .select()
      .from(workflowOutboxTable)
      .where(eq(workflowOutboxTable.idempotencyKey, `approval_decide:${approvalId}:${String(idempotencyKey)}`))
      .limit(1);
    if (priorEvent) {
      const [current] = await db
        .select()
        .from(approvalRequestsTable)
        .where(eq(approvalRequestsTable.id, approvalId))
        .limit(1);
      return res.json(current);
    }
  }

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(approvalRequestsTable)
      .where(eq(approvalRequestsTable.id, approvalId))
      .limit(1);

    if (!existing) throw createError("Approval request not found", 404);
    if (existing.requesterId === actorId) {
      throw createError("Forbidden: You cannot approve or reject your own request", 403);
    }
    if (existing.status !== "PENDING") {
      throw createError(`Duplicate decision blocked: request is already ${existing.status}`, 409);
    }
    assertIsAssignedApprover(existing, actorId, isSuperAdmin);
    if (typeof expectedVersion === "number" && existing.version !== expectedVersion) {
      throw createError("Conflict: Approval request was modified by another user. Please refresh.", 409);
    }

    const [updated] = await tx
      .update(approvalRequestsTable)
      .set({
        status: decision,
        decisionComment: comment ? String(comment) : null,
        decidedBy: actorId,
        decidedAt: new Date(),
        version: sql`${approvalRequestsTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(approvalRequestsTable.id, approvalId),
          eq(approvalRequestsTable.status, "PENDING"),
          eq(approvalRequestsTable.version, existing.version),
        ),
      )
      .returning();

    if (!updated) {
      throw createError("Conflict: Concurrent decision detected. Please refresh.", 409);
    }

    const [outboxRow] = await tx.insert(workflowOutboxTable).values({
      eventType: `APPROVAL_${decision}`,
      entityType: updated.entityType,
      entityId: updated.entityId,
      payload: { approvalId: updated.id, decision, actorId, comment: updated.decisionComment },
      idempotencyKey: idempotencyKey
        ? `approval_decide:${approvalId}:${String(idempotencyKey)}`
        : `approval_decide:${approvalId}:v${updated.version}`,
    }).returning();

    // Apply the decision to the entity in the same transaction (review 5.2-7). If the entity cannot take the
    // decision (an idea that is no longer under review, a task that is not pending) this throws and the whole
    // decision rolls back, so a request is never APPROVED while its entity stays untouched.
    await consumeApprovalOutbox(tx, outboxRow.id);

    return updated;
  });

  NotificationService.createNotification({
    userId: result.requesterId,
    title: `Request ${decision}: ${result.title}`,
    message: result.decisionComment || `Your ${result.entityType} request was marked ${decision}.`,
    type: "APPROVAL",
    priority: "HIGH",
    referenceId: result.id,
    referenceType: result.entityType,
    actionUrl: "/approvals",
  }).catch((err) => logger.warn({ err, approvalId: result.id }, "approval decision notification failed"));

  return res.json(result);
}));

// POST /api/approvals/:id/delegate — Authorized delegation to another approver
router.post("/:id/delegate", requirePermission("approvals.approve"), validateBody(DelegateApprovalBody), asyncHandler(async (req, res) => {
  const approvalId = req.params.id as string;
  const { delegatedToId } = req.body ?? {};
  if (!isValidUUID(approvalId) || !isValidUUID(String(delegatedToId))) {
    throw createError("Valid approvalId and delegatedToId are required", 400);
  }

  const [existing] = await db
    .select()
    .from(approvalRequestsTable)
    .where(eq(approvalRequestsTable.id, approvalId))
    .limit(1);
  if (!existing) throw createError("Approval request not found", 404);
  if (existing.requesterId === delegatedToId) {
    throw createError("Forbidden: Cannot delegate approval to the requester", 403);
  }
  if (existing.status !== "PENDING") {
    throw createError("Cannot delegate a completed approval request", 409);
  }
  assertIsAssignedApprover(
    existing,
    (req as any).userId,
    String((req as any).userSystemRole || "").toUpperCase() === "SUPER_ADMIN",
  );
  await assertActiveUser(String(delegatedToId), "delegatedToId");

  const [updated] = await db
    .update(approvalRequestsTable)
    .set({
      delegatedToId: String(delegatedToId),
      version: sql`${approvalRequestsTable.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(approvalRequestsTable.id, approvalId), eq(approvalRequestsTable.version, existing.version)))
    .returning();

  if (!updated) throw createError("Conflict: Approval request was modified concurrently", 409);
  return res.json(updated);
}));

export default router;
