import { Router } from "express";
import { safeHttpUrl, safeLinkOrUpload } from "../lib/htmlSafety";
import { db } from "@workspace/db";
import {
  monthlyContentPlansTable,
  contentIdeasTable,
  ideaReferencesTable,
  clientsTable,
  usersTable,
  contentPostsTable,
  tasksTable,
  projectsTable,
  approvalRequestsTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";

const router = Router();

// ─── Monthly Content Plans ────────────────────────────────────────────────────

router.get("/plans", requirePermission("ideation.view"), asyncHandler(async (req, res) => {
  const { clientId, month } = req.query as Record<string, string>;
  const conditions = [];
  if (clientId && isValidUUID(clientId)) conditions.push(eq(monthlyContentPlansTable.clientId, clientId));
  if (month) conditions.push(eq(monthlyContentPlansTable.month, month));

  const [plans, clients] = await Promise.all([
    db
      .select()
      .from(monthlyContentPlansTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(monthlyContentPlansTable.month)),
    db.select({ id: clientsTable.id, companyName: clientsTable.companyName }).from(clientsTable),
  ]);

  const clientMap = new Map(clients.map((c) => [c.id, c.companyName]));
  return res.json(plans.map((p) => ({ ...p, clientName: clientMap.get(p.clientId) ?? "Unknown Client" })));
}));

router.post("/plans", requirePermission("ideation.create"), asyncHandler(async (req, res) => {
  const { clientId, month, targets, notes, status } = req.body ?? {};
  if (!clientId || !isValidUUID(String(clientId))) throw createError("Valid clientId is required", 400);
  if (!month || !/^\d{4}-\d{2}$/.test(String(month))) throw createError("month in YYYY-MM format is required", 400);

  const [existing] = await db
    .select()
    .from(monthlyContentPlansTable)
    .where(and(eq(monthlyContentPlansTable.clientId, String(clientId)), eq(monthlyContentPlansTable.month, String(month))))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(monthlyContentPlansTable)
      .set({
        targets: targets && typeof targets === "object" ? targets : existing.targets,
        notes: notes !== undefined ? notes : existing.notes,
        status: status || existing.status,
        updatedAt: new Date(),
      })
      .where(eq(monthlyContentPlansTable.id, existing.id))
      .returning();
    return res.json(updated);
  }

  const [created] = await db
    .insert(monthlyContentPlansTable)
    .values({
      clientId: String(clientId),
      month: String(month),
      targets: targets && typeof targets === "object" ? targets : {},
      notes: notes ?? null,
      status: status || "ACTIVE",
      createdBy: (req as any).userId,
    })
    .returning();
  return res.status(201).json(created);
}));

// ─── Monthly Ideation Overview ────────────────────────────────────────────────

router.get("/overview", requirePermission("ideation.view"), asyncHandler(async (req, res) => {
  const { clientId, month } = req.query as Record<string, string>;
  const planConds = [];
  const ideaConds = [];
  if (clientId && isValidUUID(clientId)) {
    planConds.push(eq(monthlyContentPlansTable.clientId, clientId));
    ideaConds.push(eq(contentIdeasTable.clientId, clientId));
  }
  if (month) {
    planConds.push(eq(monthlyContentPlansTable.month, month));
    ideaConds.push(eq(contentIdeasTable.month, month));
  }

  const [plans, ideas] = await Promise.all([
    db.select().from(monthlyContentPlansTable).where(planConds.length ? and(...planConds) : undefined),
    db.select().from(contentIdeasTable).where(ideaConds.length ? and(...ideaConds) : undefined),
  ]);

  const ideaIds = ideas.map((i) => i.id);
  const refs = ideaIds.length > 0
    ? await db.select({ ideaId: ideaReferencesTable.ideaId }).from(ideaReferencesTable).where(inArray(ideaReferencesTable.ideaId, ideaIds))
    : [];
  const refSet = new Set(refs.map((r) => r.ideaId));

  let totalPlanned = 0;
  for (const p of plans) {
    const t = (p.targets || {}) as Record<string, number>;
    for (const v of Object.values(t)) {
      totalPlanned += Number(v) || 0;
    }
  }
  if (totalPlanned === 0) totalPlanned = ideas.length;

  const todayStr = new Date().toISOString().split("T")[0];
  const approvedStatuses = new Set(["APPROVED", "READY_FOR_PRODUCTION"]);

  const awaitingSubmission = ideas.filter((i) => i.status === "DRAFT").length;
  const awaitingApproval = ideas.filter((i) => ["SUBMITTED_FOR_REVIEW", "UNDER_REVIEW", "RESUBMITTED"].includes(i.status)).length;
  const approved = ideas.filter((i) => approvedStatuses.has(i.status)).length;
  const rejected = ideas.filter((i) => i.status === "REJECTED").length;
  const changesRequested = ideas.filter((i) => i.status === "CHANGES_REQUESTED").length;
  const productionReady = ideas.filter((i) => i.status === "READY_FOR_PRODUCTION").length;
  const withoutReferences = ideas.filter((i) => !refSet.has(i.id)).length;
  const overdueIdeation = ideas.filter(
    (i) => i.proposedDate && i.proposedDate < todayStr && !approvedStatuses.has(i.status) && i.status !== "REJECTED",
  ).length;

  return res.json({
    totalPlanned,
    totalCreated: ideas.length,
    ideasCompleted: approved,
    awaitingSubmission,
    awaitingApproval,
    approved,
    rejected,
    changesRequested,
    notStarted: Math.max(0, totalPlanned - ideas.length),
    productionReady,
    withoutReferences,
    overdueIdeation,
  });
}));

// ─── Ideas CRUD & Filtering ───────────────────────────────────────────────────

router.get("/ideas", requirePermission("ideation.view"), asyncHandler(async (req, res) => {
  const { clientId, month, contentType, status, assignedIdeatorId } = req.query as Record<string, string>;
  const conditions = [];
  if (clientId && isValidUUID(clientId)) conditions.push(eq(contentIdeasTable.clientId, clientId));
  if (month) conditions.push(eq(contentIdeasTable.month, month));
  if (contentType && contentType !== "ALL") conditions.push(eq(contentIdeasTable.contentType, contentType));
  if (status && status !== "ALL") conditions.push(eq(contentIdeasTable.status, status));
  if (assignedIdeatorId && isValidUUID(assignedIdeatorId)) {
    conditions.push(eq(contentIdeasTable.assignedIdeatorId, assignedIdeatorId));
  }

  const [ideas, clients, users] = await Promise.all([
    db
      .select()
      .from(contentIdeasTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(contentIdeasTable.createdAt)),
    db.select({ id: clientsTable.id, companyName: clientsTable.companyName }).from(clientsTable),
    db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable),
  ]);

  const ideaIds = ideas.map((i) => i.id);
  const linkedPostIds = ideas.map((i) => i.linkedContentPostId).filter((id): id is string => Boolean(id));

  const [refs, posts] = await Promise.all([
    ideaIds.length > 0
      ? db.select().from(ideaReferencesTable).where(inArray(ideaReferencesTable.ideaId, ideaIds))
      : Promise.resolve([]),
    linkedPostIds.length > 0
      ? db.select().from(contentPostsTable).where(inArray(contentPostsTable.id, linkedPostIds))
      : Promise.resolve([]),
  ]);

  const clientMap = new Map(clients.map((c) => [c.id, c.companyName]));
  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const postMap = new Map(posts.map((p) => [p.id, p]));
  const refsByIdea = new Map<string, typeof refs>();
  for (const r of refs) {
    const arr = refsByIdea.get(r.ideaId) ?? [];
    arr.push(r);
    refsByIdea.set(r.ideaId, arr);
  }

  return res.json(
    ideas.map((idea) => ({
      ...idea,
      clientName: clientMap.get(idea.clientId) ?? "Unknown",
      ideatorName: idea.assignedIdeatorId ? (userMap.get(idea.assignedIdeatorId) ?? "Unassigned") : "Unassigned",
      reviewerName: idea.reviewerId ? (userMap.get(idea.reviewerId) ?? "Unassigned") : "Unassigned",
      references: refsByIdea.get(idea.id) ?? [],
      linkedPost: idea.linkedContentPostId ? (postMap.get(idea.linkedContentPostId) ?? null) : null,
    })),
  );
}));

router.post("/ideas", requirePermission("ideation.create"), asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  if (!b.clientId || !isValidUUID(String(b.clientId))) throw createError("Valid clientId is required", 400);
  if (!b.title || !String(b.title).trim()) throw createError("Idea title is required", 400);
  const month = b.month && /^\d{4}-\d{2}$/.test(String(b.month))
    ? String(b.month)
    : new Date().toISOString().slice(0, 7);

  const actorId = (req as any).userId;
  const [created] = await db.transaction(async (tx) => {
    const [idea] = await tx
      .insert(contentIdeasTable)
      .values({
        clientId: String(b.clientId),
        planId: b.planId && isValidUUID(String(b.planId)) ? String(b.planId) : null,
        campaignName: b.campaignName ?? null,
        month,
        proposedDate: b.proposedDate ?? null,
        contentType: b.contentType || "REEL",
        contentPillar: b.contentPillar ?? null,
        title: String(b.title).trim(),
        mainConcept: b.mainConcept ?? null,
        creativeDirection: b.creativeDirection ?? null,
        objective: b.objective ?? null,
        targetAudience: b.targetAudience ?? null,
        hook: b.hook ?? null,
        outline: b.outline ?? null,
        captionDirection: b.captionDirection ?? null,
        cta: b.cta ?? null,
        requiredAssets: b.requiredAssets ?? null,
        complexity: b.complexity || "MEDIUM",
        assignedIdeatorId: b.assignedIdeatorId && isValidUUID(String(b.assignedIdeatorId)) ? String(b.assignedIdeatorId) : actorId,
        reviewerId: b.reviewerId && isValidUUID(String(b.reviewerId)) ? String(b.reviewerId) : null,
        status: "DRAFT",
        createdBy: actorId,
      })
      .returning();

    if (Array.isArray(b.references) && b.references.length > 0) {
      await tx.insert(ideaReferencesTable).values(
        b.references.map((ref: any) => ({
          ideaId: idea.id,
          type: ref.type || "URL",
          title: ref.title ?? null,
          url: ref.url ?? null,
          fileUrl: ref.fileUrl ?? null,
          notes: ref.notes ?? null,
          addedBy: actorId,
        })),
      );
    }

    return [idea];
  });

  return res.status(201).json(created);
}));

router.patch("/ideas/:id", requirePermission("ideation.edit"), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const b = req.body ?? {};
  const [existing] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1);
  if (!existing) throw createError("Idea not found", 404);

  const updatable: Record<string, unknown> = { updatedAt: new Date(), version: sql`${contentIdeasTable.version} + 1` };
  const fields = [
    "campaignName", "month", "proposedDate", "contentType", "contentPillar",
    "title", "mainConcept", "creativeDirection", "objective", "targetAudience",
    "hook", "outline", "captionDirection", "cta", "requiredAssets", "complexity",
    "assignedIdeatorId", "reviewerId",
  ] as const;

  for (const f of fields) {
    if (b[f] !== undefined) updatable[f] = b[f];
  }

  const [updated] = await db
    .update(contentIdeasTable)
    .set(updatable)
    .where(eq(contentIdeasTable.id, ideaId))
    .returning();

  return res.json(updated);
}));

// ─── Reference Management ─────────────────────────────────────────────────────

router.post("/ideas/:id/references", requirePermission("ideation.edit"), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const { type, title, url, fileUrl, notes } = req.body ?? {};
  if (!url && !fileUrl && !notes) {
    throw createError("At least a reference URL, uploaded file, or note is required", 400);
  }

  if (url && !safeHttpUrl(url)) throw createError("url must be a valid http(s) URL", 400);
  if (fileUrl && !safeLinkOrUpload(fileUrl)) throw createError("fileUrl must be an uploaded file or http(s) URL", 400);

  const [created] = await db
    .insert(ideaReferencesTable)
    .values({
      ideaId,
      type: type || "URL",
      title: title ?? null,
      url: url ?? null,
      fileUrl: fileUrl ?? null,
      notes: notes ?? null,
      addedBy: (req as any).userId,
    })
    .returning();

  return res.status(201).json(created);
}));

router.delete("/ideas/:id/references/:refId", requirePermission("ideation.edit"), asyncHandler(async (req, res) => {
  const refId = req.params.refId as string;
  if (!isValidUUID(refId)) throw createError("Invalid reference ID format", 400);

  await db.delete(ideaReferencesTable).where(eq(ideaReferencesTable.id, refId));
  return res.status(204).send();
}));

// ─── Submit Ideation for Review (Mandatory Reference & Field Gate) ────────────

router.post("/ideas/:id/submit", requirePermission("ideation.create"), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const actorId = (req as any).userId;
  const [idea] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1);
  if (!idea) throw createError("Idea not found", 404);

  if (!["DRAFT", "CHANGES_REQUESTED"].includes(idea.status)) {
    throw createError(`Cannot submit idea from status ${idea.status}`, 409);
  }

  const refs = await db.select().from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, ideaId));
  const missing: string[] = [];
  if (!idea.title?.trim()) missing.push("title");
  if (!idea.mainConcept?.trim()) missing.push("mainConcept");
  if (!idea.contentType?.trim()) missing.push("contentType");
  if (refs.length === 0) missing.push("references (at least 1 reference is required)");

  if (missing.length > 0) {
    throw createError(`Cannot submit idea — missing mandatory fields: ${missing.join(", ")}`, 400);
  }

  const nextStatus = idea.status === "CHANGES_REQUESTED" ? "RESUBMITTED" : "SUBMITTED_FOR_REVIEW";

  const [updated] = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(contentIdeasTable)
      .set({
        status: nextStatus,
        submissionDate: new Date(),
        revisionCount: idea.status === "CHANGES_REQUESTED" ? idea.revisionCount + 1 : idea.revisionCount,
        version: sql`${contentIdeasTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(contentIdeasTable.id, ideaId))
      .returning();

    await tx.insert(approvalRequestsTable).values({
      entityType: "IDEATION",
      entityId: idea.id,
      title: `Ideation Review: ${idea.title}`,
      requesterId: actorId,
      approverId: idea.reviewerId ?? null,
      dueDate: idea.proposedDate ?? null,
      idempotencyKey: `ideation_submit:${idea.id}:v${row.version}`,
      metadata: { clientId: idea.clientId, month: idea.month, contentType: idea.contentType },
    });

    await tx.insert(workflowOutboxTable).values({
      eventType: "IDEATION_SUBMITTED",
      entityType: "IDEATION",
      entityId: idea.id,
      payload: { ideaId: idea.id, status: nextStatus, submittedBy: actorId },
      idempotencyKey: `outbox_ideation_sub:${idea.id}:v${row.version}`,
    });

    return [row];
  });

  if (idea.reviewerId && idea.reviewerId !== actorId) {
    NotificationService.createNotification({
      userId: idea.reviewerId,
      title: `Ideation Ready for Review: ${idea.title}`,
      message: `A ${idea.contentType} idea was submitted for your review.`,
      type: "APPROVAL",
      priority: "HIGH",
      referenceId: idea.id,
      referenceType: "IDEATION",
      actionUrl: "/ideation",
    }).catch(() => {});
  }

  return res.json(updated);
}));

// ─── Review / Approve / Reject / Request Changes / Reopen ─────────────────────

router.post("/ideas/:id/review", requirePermission("ideation.approve"), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const actorId = (req as any).userId;
  const { action, comment, promoteToProduction = true } = req.body ?? {};
  const validActions = ["UNDER_REVIEW", "CHANGES_REQUESTED", "APPROVED", "REJECTED", "REOPEN"];
  if (!validActions.includes(action)) {
    throw createError(`Invalid review action. Must be one of: ${validActions.join(", ")}`, 400);
  }

  const [idea] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1);
  if (!idea) throw createError("Idea not found", 404);

  if ((action === "APPROVED" || action === "REJECTED") && (idea.assignedIdeatorId === actorId || idea.createdBy === actorId)) {
    throw createError("Forbidden: Ideators cannot approve or reject their own ideas", 403);
  }
  if (action === "REJECTED" && !String(comment || "").trim()) {
    throw createError("A rejection reason is required", 400);
  }
  if (action === "REOPEN" && !String(comment || "").trim()) {
    throw createError("A recorded reason is required to reopen an approved idea", 400);
  }

  const result = await db.transaction(async (tx) => {
    let nextStatus = action;
    let linkedContentPostId = idea.linkedContentPostId;
    let linkedTaskId = idea.linkedTaskId;

    if (action === "REOPEN") {
      nextStatus = "CHANGES_REQUESTED";
    } else if (action === "APPROVED" && promoteToProduction) {
      nextStatus = "READY_FOR_PRODUCTION";
      if (!linkedContentPostId) {
        const refs = await tx.select().from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, idea.id));
        const [post] = await tx
          .insert(contentPostsTable)
          .values({
            title: idea.title,
            clientId: idea.clientId,
            contentType: idea.contentType,
            format: idea.contentType,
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

        const [clientProject] = await tx
          .select({ id: projectsTable.id })
          .from(projectsTable)
          .where(eq(projectsTable.clientId, idea.clientId))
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
      }
    }

    const [updated] = await tx
      .update(contentIdeasTable)
      .set({
        status: nextStatus,
        reviewerId: idea.reviewerId || actorId,
        reviewerComments: comment ? String(comment) : idea.reviewerComments,
        rejectionReason: action === "REJECTED" ? String(comment) : idea.rejectionReason,
        reopenReason: action === "REOPEN" ? String(comment) : idea.reopenReason,
        approvedAt: action === "APPROVED" ? new Date() : (action === "REOPEN" ? null : idea.approvedAt),
        approvedBy: action === "APPROVED" ? actorId : (action === "REOPEN" ? null : idea.approvedBy),
        linkedContentPostId,
        linkedTaskId,
        version: sql`${contentIdeasTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(contentIdeasTable.id, ideaId))
      .returning();

    await tx.insert(workflowOutboxTable).values({
      eventType: `IDEATION_${nextStatus}`,
      entityType: "IDEATION",
      entityId: idea.id,
      payload: { ideaId: idea.id, action, nextStatus, actorId, linkedContentPostId },
      idempotencyKey: `outbox_ideation_rev:${idea.id}:v${updated.version}`,
    });

    return updated;
  });

  if (idea.assignedIdeatorId && idea.assignedIdeatorId !== actorId) {
    NotificationService.createNotification({
      userId: idea.assignedIdeatorId,
      title: `Idea ${result.status.replace(/_/g, " ")}: ${idea.title}`,
      message: comment ? String(comment) : `Your idea was updated to ${result.status}.`,
      type: "APPROVAL",
      priority: "HIGH",
      referenceId: idea.id,
      referenceType: "IDEATION",
      actionUrl: "/ideation",
    }).catch(() => {});
  }

  return res.json(result);
}));

export default router;
