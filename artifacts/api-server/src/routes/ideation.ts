import { Router } from "express";
import { safeHttpUrl, safeLinkOrUpload } from "../lib/htmlSafety";
import { db } from "@workspace/db";
import {
  AddIdeationIdeaReferenceBody,
  CreateIdeationIdeaBody,
  ReviewIdeationIdeaBody,
  UpdateIdeationIdeaBody,
  UpsertIdeationPlanBody,
} from "@workspace/api-zod";
import {
  monthlyContentPlansTable,
  contentIdeasTable,
  ideaReferencesTable,
  clientsTable,
  usersTable,
  contentPostsTable,
  approvalRequestsTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { hasPermission, requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { logger } from "../lib/logger";
import { monthIST, todayIST } from "../lib/ist";
import { assertTransition, assertOneOf } from "../lib/stateMachine";
import {
  COMPLEXITIES,
  CONTENT_TYPES,
  IDEA_EDITABLE_STATUSES,
  IDEA_TRANSITIONS,
  REVIEW_ACTIONS,
  applyIdeaReview,
  type IdeaStatus,
  type ReviewAction,
} from "../lib/ideationReview";

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function validDate(v: unknown): boolean {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Validates the optional fields shared by idea create and edit; returns the cleaned values. */
async function cleanIdeaFields(b: Record<string, any>, opts: { partial: boolean }) {
  const out: Record<string, unknown> = {};
  const textFields = [
    "campaignName", "contentPillar", "mainConcept", "creativeDirection", "objective", "targetAudience",
    "hook", "outline", "captionDirection", "cta", "requiredAssets",
  ] as const;
  for (const f of textFields) {
    if (b[f] === undefined) continue;
    if (b[f] !== null && typeof b[f] !== "string") throw createError(`${f} must be text`, 400, "INVALID_VALUE", f);
    out[f] = b[f] === null || b[f] === "" ? null : String(b[f]);
  }
  if (b.title !== undefined || !opts.partial) {
    if (typeof b.title !== "string" || !b.title.trim()) throw createError("Idea title is required", 400, "INVALID_VALUE", "title");
    out.title = b.title.trim();
  }
  if (b.month !== undefined && b.month !== null && b.month !== "") {
    if (!MONTH_RE.test(String(b.month))) throw createError("month must be YYYY-MM", 400, "INVALID_VALUE", "month");
    out.month = String(b.month);
  }
  if (b.proposedDate !== undefined) {
    if (b.proposedDate === null || b.proposedDate === "") out.proposedDate = null;
    else if (!validDate(b.proposedDate)) throw createError("proposedDate must be a valid YYYY-MM-DD date", 400, "INVALID_VALUE", "proposedDate");
    else out.proposedDate = String(b.proposedDate);
  }
  if (b.contentType !== undefined && b.contentType !== null && b.contentType !== "") {
    out.contentType = assertOneOf(b.contentType, CONTENT_TYPES, "contentType");
  }
  if (b.complexity !== undefined && b.complexity !== null && b.complexity !== "") {
    out.complexity = assertOneOf(b.complexity, COMPLEXITIES, "complexity");
  }
  const userFields = ["assignedIdeatorId", "reviewerId"] as const;
  const ids: string[] = [];
  for (const f of userFields) {
    if (b[f] === undefined) continue;
    if (b[f] === null || b[f] === "") {
      out[f] = null;
      continue;
    }
    if (!isValidUUID(String(b[f]))) throw createError(`${f} must be a valid ID`, 400, "INVALID_VALUE", f);
    out[f] = String(b[f]);
    ids.push(String(b[f]));
  }
  if (ids.length) {
    const found = await db.select({ id: usersTable.id }).from(usersTable).where(inArray(usersTable.id, ids));
    const have = new Set(found.map((u) => u.id));
    for (const f of userFields) {
      if (typeof out[f] === "string" && !have.has(out[f] as string)) throw createError(`${f} does not match a user`, 400, "INVALID_VALUE", f);
    }
  }
  return out;
}

// What this account may do here, so the page offers only actions the routes below accept.
router.get("/access", requirePermission("ideation.view"), asyncHandler(async (req, res) => {
  return res.json({
    create: hasPermission(req, "ideation.create"),
    edit: hasPermission(req, "ideation.edit"),
    approve: hasPermission(req, "ideation.approve"),
  });
}));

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

router.post("/plans", requirePermission("ideation.create"), validateBody(UpsertIdeationPlanBody), asyncHandler(async (req, res) => {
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

  const todayStr = todayIST();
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

/**
 * A reference needs a link, a file or a note. Links are shown as clickable links, so only web addresses and our own
 * uploads may be stored.
 */
function assertReference(ref: any) {
  if (!ref?.url && !ref?.fileUrl && !ref?.notes) {
    throw createError("At least a reference URL, uploaded file, or note is required", 400);
  }
  if (ref?.url && !safeHttpUrl(ref.url)) throw createError("url must be a valid http(s) URL", 400);
  if (ref?.fileUrl && !safeLinkOrUpload(ref.fileUrl)) throw createError("fileUrl must be an uploaded file or http(s) URL", 400);
}

router.post("/ideas", requirePermission("ideation.create"), validateBody(CreateIdeationIdeaBody), asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  if (!b.clientId || !isValidUUID(String(b.clientId))) throw createError("Valid clientId is required", 400);
  const fields = await cleanIdeaFields(b, { partial: false });

  const [client] = await db.select({ id: clientsTable.id }).from(clientsTable).where(eq(clientsTable.id, String(b.clientId))).limit(1);
  if (!client) throw createError("Client not found", 404, "NOT_FOUND", "clientId");
  if (b.planId) {
    if (!isValidUUID(String(b.planId))) throw createError("planId must be a valid ID", 400, "INVALID_VALUE", "planId");
    const [plan] = await db
      .select({ id: monthlyContentPlansTable.id, clientId: monthlyContentPlansTable.clientId })
      .from(monthlyContentPlansTable)
      .where(eq(monthlyContentPlansTable.id, String(b.planId)))
      .limit(1);
    if (!plan) throw createError("Plan not found", 404, "NOT_FOUND", "planId");
    if (plan.clientId !== String(b.clientId)) throw createError("planId belongs to another client", 400, "INVALID_VALUE", "planId");
  }
  if (Array.isArray(b.references)) b.references.forEach(assertReference);
  const month = (fields.month as string | undefined) ?? monthIST();

  const actorId = (req as any).userId;
  const [created] = await db.transaction(async (tx) => {
    const [idea] = await tx
      .insert(contentIdeasTable)
      .values({
        clientId: String(b.clientId),
        planId: b.planId ? String(b.planId) : null,
        campaignName: (fields.campaignName as string | null | undefined) ?? null,
        month,
        proposedDate: (fields.proposedDate as string | null | undefined) ?? null,
        contentType: (fields.contentType as string | undefined) ?? "REEL",
        contentPillar: (fields.contentPillar as string | null | undefined) ?? null,
        title: fields.title as string,
        mainConcept: (fields.mainConcept as string | null | undefined) ?? null,
        creativeDirection: (fields.creativeDirection as string | null | undefined) ?? null,
        objective: (fields.objective as string | null | undefined) ?? null,
        targetAudience: (fields.targetAudience as string | null | undefined) ?? null,
        hook: (fields.hook as string | null | undefined) ?? null,
        outline: (fields.outline as string | null | undefined) ?? null,
        captionDirection: (fields.captionDirection as string | null | undefined) ?? null,
        cta: (fields.cta as string | null | undefined) ?? null,
        requiredAssets: (fields.requiredAssets as string | null | undefined) ?? null,
        complexity: (fields.complexity as string | undefined) ?? "MEDIUM",
        assignedIdeatorId: (fields.assignedIdeatorId as string | null | undefined) ?? actorId,
        reviewerId: (fields.reviewerId as string | null | undefined) ?? null,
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

router.patch("/ideas/:id", requirePermission("ideation.edit"), validateBody(UpdateIdeationIdeaBody), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const b = req.body ?? {};
  const cleaned = await cleanIdeaFields(b, { partial: true });
  const assignmentOnly = ["assignedIdeatorId", "reviewerId"];
  const contentKeys = Object.keys(cleaned).filter((k) => !assignmentOnly.includes(k));

  const updated = await db.transaction(async (tx) => {
    // Lock and re-read: the status check below must see the row a concurrent review may just have changed.
    const [existing] = await tx.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1).for("update");
    if (!existing) throw createError("Idea not found", 404);

    // Review 5.2-8: content fields are only editable while the idea is a draft or sent back for changes.
    if (contentKeys.length > 0 && !IDEA_EDITABLE_STATUSES.includes(existing.status)) {
      throw createError(
        `An idea in status ${existing.status} cannot be edited. Ask the reviewer to request changes or reopen it first.`,
        409,
        "INVALID_STATE",
        "status",
      );
    }
    const [row] = await tx
      .update(contentIdeasTable)
      .set({ ...cleaned, updatedAt: new Date(), version: sql`${contentIdeasTable.version} + 1` })
      .where(eq(contentIdeasTable.id, ideaId))
      .returning();
    return row;
  });

  return res.json(updated);
}));

// ─── Reference Management ─────────────────────────────────────────────────────

router.post("/ideas/:id/references", requirePermission("ideation.edit"), validateBody(AddIdeationIdeaReferenceBody), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const { type, title, url, fileUrl, notes } = req.body ?? {};
  assertReference({ url, fileUrl, notes });

  const [idea] = await db.select({ id: contentIdeasTable.id, status: contentIdeasTable.status }).from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1);
  if (!idea) throw createError("Idea not found", 404);
  if (!IDEA_EDITABLE_STATUSES.includes(idea.status)) {
    throw createError(`References cannot be changed while the idea is ${idea.status}`, 409, "INVALID_STATE", "status");
  }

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
  const ideaId = req.params.id as string;
  const refId = req.params.refId as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);
  if (!isValidUUID(refId)) throw createError("Invalid reference ID format", 400);

  const [idea] = await db.select({ status: contentIdeasTable.status }).from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1);
  if (!idea) throw createError("Idea not found", 404);
  if (!IDEA_EDITABLE_STATUSES.includes(idea.status)) {
    throw createError(`References cannot be changed while the idea is ${idea.status}`, 409, "INVALID_STATE", "status");
  }

  // Scoped to the idea in the URL: a reference id of another idea is not deleted through this one.
  await db.delete(ideaReferencesTable).where(and(eq(ideaReferencesTable.id, refId), eq(ideaReferencesTable.ideaId, ideaId)));
  return res.status(204).send();
}));

// ─── Submit Ideation for Review (Mandatory Reference & Field Gate) ────────────

router.post("/ideas/:id/submit", requirePermission("ideation.create"), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const actorId = (req as any).userId;

  const { idea, updated } = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, ideaId)).limit(1).for("update");
    if (!current) throw createError("Idea not found", 404);

    if (!["DRAFT", "CHANGES_REQUESTED"].includes(current.status)) {
      throw createError(`Cannot submit idea from status ${current.status}`, 409);
    }

    const refs = await tx.select({ id: ideaReferencesTable.id }).from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, ideaId));
    const missing: string[] = [];
    if (!current.title?.trim()) missing.push("title");
    if (!current.mainConcept?.trim()) missing.push("mainConcept");
    if (!current.contentType?.trim()) missing.push("contentType");
    if (refs.length === 0) missing.push("references (at least 1 reference is required)");

    if (missing.length > 0) {
      throw createError(`Cannot submit idea — missing mandatory fields: ${missing.join(", ")}`, 400);
    }

    const nextStatus: IdeaStatus = current.status === "CHANGES_REQUESTED" ? "RESUBMITTED" : "SUBMITTED_FOR_REVIEW";
    assertTransition(IDEA_TRANSITIONS, current.status as IdeaStatus, nextStatus, "idea");

    const [row] = await tx
      .update(contentIdeasTable)
      .set({
        status: nextStatus,
        submissionDate: new Date(),
        revisionCount: current.status === "CHANGES_REQUESTED" ? current.revisionCount + 1 : current.revisionCount,
        version: sql`${contentIdeasTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(contentIdeasTable.id, ideaId))
      .returning();

    await tx.insert(approvalRequestsTable).values({
      entityType: "IDEATION",
      entityId: current.id,
      title: `Ideation Review: ${current.title}`,
      requesterId: actorId,
      approverId: current.reviewerId ?? null,
      dueDate: current.proposedDate ?? null,
      idempotencyKey: `ideation_submit:${current.id}:v${row.version}`,
      metadata: { clientId: current.clientId, month: current.month, contentType: current.contentType },
    });

    await tx.insert(workflowOutboxTable).values({
      eventType: "IDEATION_SUBMITTED",
      entityType: "IDEATION",
      entityId: current.id,
      payload: { ideaId: current.id, status: nextStatus, submittedBy: actorId },
      status: "PROCESSED",
      processedAt: new Date(),
      idempotencyKey: `outbox_ideation_sub:${current.id}:v${row.version}`,
    });

    return { idea: current, updated: row };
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
    }).catch((err) => logger.warn({ err, ideaId }, "ideation submit notification failed"));
  }

  return res.json(updated);
}));

// ─── Review / Approve / Reject / Request Changes / Reopen ─────────────────────

router.post("/ideas/:id/review", requirePermission("ideation.approve"), validateBody(ReviewIdeationIdeaBody), asyncHandler(async (req, res) => {
  const ideaId = req.params.id as string;
  if (!isValidUUID(ideaId)) throw createError("Invalid idea ID format", 400);

  const actorId = (req as any).userId;
  const { action, comment, promoteToProduction = true } = req.body ?? {};
  if (!(REVIEW_ACTIONS as readonly string[]).includes(action)) {
    throw createError(`Invalid review action. Must be one of: ${REVIEW_ACTIONS.join(", ")}`, 400);
  }

  // Lock + re-read + state table + promotion all happen inside one transaction (see applyIdeaReview).
  const { idea: result, ideatorId, title } = await db.transaction((tx) =>
    applyIdeaReview(tx, ideaId, {
      action: action as ReviewAction,
      comment: comment == null ? null : String(comment),
      actorId,
      promoteToProduction: promoteToProduction !== false,
    }),
  );

  if (ideatorId && ideatorId !== actorId) {
    NotificationService.createNotification({
      userId: ideatorId,
      title: `Idea ${result.status.replace(/_/g, " ")}: ${title}`,
      message: comment ? String(comment) : `Your idea was updated to ${result.status}.`,
      type: "APPROVAL",
      priority: "HIGH",
      referenceId: result.id,
      referenceType: "IDEATION",
      actionUrl: "/ideation",
    }).catch((err) => logger.warn({ err, ideaId }, "ideation review notification failed"));
  }

  return res.json(result);
}));

export default router;
