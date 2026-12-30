import { Router } from "express";
import { db } from "@workspace/db";
import {
  clientsTable,
  projectsTable,
  tasksTable,
  contentPostsTable,
  contentIdeasTable,
  ideaReferencesTable,
  monthlyContentPlansTable,
  monthlyDeliverySnapshotsTable,
  workflowOutboxTable,
  usersTable,
} from "@workspace/db/schema";
import { CreateDeliveryTruthSnapshotBody } from "@workspace/api-zod";
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, sql, type AnyColumn } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requireAnyPermission, requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { isValidUUID } from "../lib/validation";
import { accessibleClientIds, canViewAllClients, assertClientAccess } from "../lib/clientAccess";
import { addDays, istDate, monthIST, startOfDayIST, todayIST } from "../lib/ist";
import { TASK_DONE_STATUSES } from "../lib/statusConstants";

const router = Router();

export interface AttentionAlert {
  id: string;
  category:
    | "APPROVED_AWAITING_UPLOAD"
    | "UPLOADED_AWAITING_PUBLISH"
    | "MISSING_REFERENCES"
    | "PENDING_IDEATION_APPROVAL"
    | "OVERDUE_REVISIONS"
    | "UNASSIGNED_TASKS"
    | "MISSING_PUBLICATION_LINKS"
    | "CLIENT_APPROVALS_PENDING"
    | "DEADLINES_APPROACHING"
    | "FAILED_WORKFLOW_OPERATIONS";
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  title: string;
  subtitle: string;
  entityType: string;
  entityId: string;
  actionUrl: string;
  responsibleName: string;
  dueDate?: string | null;
}

export async function computeDeliveryTruth(params: { month?: string; clientId?: string; visibleClientIds?: string[] | null }) {
  const month = params.month && /^\d{4}-\d{2}$/.test(params.month)
    ? params.month
    : monthIST();
  const clientFilter = params.clientId && isValidUUID(params.clientId) ? params.clientId : null;

  const todayStr = todayIST();
  const soonDate = addDays(todayStr, 3);

  // null = every client. Otherwise everything below is limited to the caller's own clients.
  const visible = params.visibleClientIds ?? null;
  const isScoped = Boolean(clientFilter || visible);
  /** Limits a query to the chosen client and to the clients the caller may see. */
  const inScope = (clientColumn: AnyColumn) =>
    and(clientFilter ? eq(clientColumn, clientFilter) : undefined, visible ? inArray(clientColumn, visible) : undefined);

  const liveProjects = and(isNull(projectsTable.deletedAt), inScope(projectsTable.clientId));
  // In a client view only tasks of that client's projects count; the agency-wide view also has tasks without a project.
  const scopedTasks = and(
    isNull(tasksTable.deletedAt),
    isScoped
      ? inArray(tasksTable.projectId, db.select({ id: projectsTable.id }).from(projectsTable).where(liveProjects))
      : undefined,
  );
  const isOpenTask = notInArray(sql`COALESCE(${tasksTable.status}, '')`, [...TASK_DONE_STATUSES, "CANCELLED"]);
  const monthIdeas = and(eq(contentIdeasTable.month, month), inScope(contentIdeasTable.clientId));

  // Two waves of at most five queries: the connection pool holds ten and is shared by every request.
  const [scopedPosts, scopedIdeas, [projectCount], [taskCounts], unassignedTasks] = await Promise.all([
    db
      .select({
        id: contentPostsTable.id,
        title: contentPostsTable.title,
        clientId: contentPostsTable.clientId,
        ideaId: contentPostsTable.ideaId,
        contentType: contentPostsTable.contentType,
        format: contentPostsTable.format,
        scheduledAt: contentPostsTable.scheduledAt,
        status: contentPostsTable.status,
        approvalStatus: contentPostsTable.approvalStatus,
        internalApprovalStatus: contentPostsTable.internalApprovalStatus,
        clientApprovalStatus: contentPostsTable.clientApprovalStatus,
        finalUploadStatus: contentPostsTable.finalUploadStatus,
        publishingStatus: contentPostsTable.publishingStatus,
        verificationStatus: contentPostsTable.verificationStatus,
        needsRevision: contentPostsTable.needsRevision,
        publishedUrl: contentPostsTable.publishedUrl,
        publicationProofUrl: contentPostsTable.publicationProofUrl,
        assigneeId: contentPostsTable.assigneeId,
        currentOwnerId: contentPostsTable.currentOwnerId,
        editorId: contentPostsTable.editorId,
        designerId: contentPostsTable.designerId,
        publisherId: contentPostsTable.publisherId,
        approverId: contentPostsTable.approverId,
      })
      .from(contentPostsTable)
      .where(
        and(
          inScope(contentPostsTable.clientId),
          // A post belongs to one month only: its post date, else the IST day it was published. Undated ones count in none.
          sql`CASE WHEN COALESCE(${contentPostsTable.scheduledAt}, '') <> '' THEN ${contentPostsTable.scheduledAt}
            ELSE to_char(${contentPostsTable.publishedAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') END LIKE ${`${month}%`}`,
        ),
      )
      .orderBy(asc(contentPostsTable.createdAt), asc(contentPostsTable.id)),
    db
      .select({
        id: contentIdeasTable.id,
        title: contentIdeasTable.title,
        clientId: contentIdeasTable.clientId,
        status: contentIdeasTable.status,
        proposedDate: contentIdeasTable.proposedDate,
        assignedIdeatorId: contentIdeasTable.assignedIdeatorId,
        reviewerId: contentIdeasTable.reviewerId,
      })
      .from(contentIdeasTable)
      .where(monthIdeas)
      .orderBy(asc(contentIdeasTable.createdAt), asc(contentIdeasTable.id)),
    db
      .select({ active: sql<number>`(count(*) FILTER (WHERE ${projectsTable.status} IS DISTINCT FROM 'COMPLETED'))::int` })
      .from(projectsTable)
      .where(liveProjects),
    db
      .select({
        overdue: sql<number>`(count(*) FILTER (WHERE ${and(lt(tasksTable.dueDate, startOfDayIST(todayStr)), isOpenTask)}))::int`,
        blocked: sql<number>`(count(*) FILTER (WHERE ${tasksTable.status} = 'BLOCKED'))::int`,
      })
      .from(tasksTable)
      .where(scopedTasks),
    db
      .select({ id: tasksTable.id, title: tasksTable.title, dueDate: tasksTable.dueDate })
      .from(tasksTable)
      .where(and(scopedTasks, isNull(tasksTable.assigneeId), isOpenTask))
      .orderBy(asc(tasksTable.createdAt), asc(tasksTable.id)),
  ]);

  const [clients, plans, users, refs, outboxFailures] = await Promise.all([
    db
      .select({
        id: clientsTable.id,
        companyName: clientsTable.companyName,
        status: clientsTable.status,
        deliverableQuotas: clientsTable.deliverableQuotas,
      })
      .from(clientsTable)
      .where(and(isNull(clientsTable.deletedAt), inScope(clientsTable.id)))
      .orderBy(asc(clientsTable.createdAt), asc(clientsTable.id)),
    db
      .select({ clientId: monthlyContentPlansTable.clientId, targets: monthlyContentPlansTable.targets })
      .from(monthlyContentPlansTable)
      .where(and(eq(monthlyContentPlansTable.month, month), inScope(monthlyContentPlansTable.clientId))),
    db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable),
    scopedIdeas.length
      ? db
          .select({ ideaId: ideaReferencesTable.ideaId })
          .from(ideaReferencesTable)
          .where(inArray(ideaReferencesTable.ideaId, db.select({ id: contentIdeasTable.id }).from(contentIdeasTable).where(monthIdeas)))
      : [],
    // Outbox failures are not tied to a client, so they only belong on the agency-wide view.
    isScoped
      ? []
      : db
          .select({
            id: workflowOutboxTable.id,
            eventType: workflowOutboxTable.eventType,
            entityType: workflowOutboxTable.entityType,
            entityId: workflowOutboxTable.entityId,
            lastError: workflowOutboxTable.lastError,
          })
          .from(workflowOutboxTable)
          .where(eq(workflowOutboxTable.status, "FAILED"))
          .orderBy(asc(workflowOutboxTable.createdAt), asc(workflowOutboxTable.id)),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const refIdeaSet = new Set(refs.map((r) => r.ideaId));

  const activeClients = clients.filter((c) => c.status === "ACTIVE");

  const nonCancelledPosts = scopedPosts.filter((p) => p.status !== "CANCELLED");
  const isCreativeApproved = (p: typeof scopedPosts[number]) =>
    p.internalApprovalStatus === "APPROVED" || p.approvalStatus === "APPROVED";
  const isUploaded = (p: typeof scopedPosts[number]) => p.finalUploadStatus === "UPLOADED";
  // The calendar's "Mark Published" moves the status; the delivery lifecycle sets publishingStatus. Either counts.
  const isPublished = (p: typeof scopedPosts[number]) =>
    p.publishingStatus === "PUBLISHED" || ["PUBLISHED", "POSTED", "COMPLETED"].includes(p.status ?? "");
  const isVerified = (p: typeof scopedPosts[number]) => p.verificationStatus === "SYSTEM_VERIFIED";

  const approvedContent = nonCancelledPosts.filter(isCreativeApproved).length;
  const approvedAwaitingUpload = nonCancelledPosts.filter((p) => isCreativeApproved(p) && !isUploaded(p) && !isPublished(p)).length;
  const uploadedAwaitingPublish = nonCancelledPosts.filter((p) => isUploaded(p) && !isPublished(p)).length;
  const publishedAndVerified = nonCancelledPosts.filter((p) => isPublished(p) && isVerified(p)).length;
  const scheduledOverdue = nonCancelledPosts.filter(
    (p) => p.scheduledAt && p.scheduledAt < todayStr && !isPublished(p),
  ).length;

  const pendingIdeation = scopedIdeas.filter((i) => ["DRAFT", "CHANGES_REQUESTED"].includes(i.status)).length;
  const pendingReviews =
    scopedIdeas.filter((i) => ["SUBMITTED_FOR_REVIEW", "UNDER_REVIEW", "RESUBMITTED"].includes(i.status)).length +
    // internalApprovalStatus is PENDING from creation, so only the stage says a post is waiting for review.
    nonCancelledPosts.filter((p) => p.status === "IN_REVIEW").length;

  // Total planned from monthly_content_plans or client deliverableQuotas
  let totalPlanned = 0;
  for (const plan of plans) {
    const t = (plan.targets || {}) as Record<string, number>;
    for (const v of Object.values(t)) totalPlanned += Number(v) || 0;
  }
  if (totalPlanned === 0) totalPlanned = Math.max(nonCancelledPosts.length, scopedIdeas.length);

  // Build 10 Attention Required Alert Categories
  const alerts: AttentionAlert[] = [];

  for (const p of nonCancelledPosts) {
    const cName = p.clientId ? (clientMap.get(p.clientId)?.companyName ?? "Client") : "Client";
    const owner = p.publisherId || p.editorId || p.assigneeId || p.currentOwnerId;
    const ownerName = owner ? (userMap.get(owner) ?? "Unassigned") : "Unassigned";

    if (isCreativeApproved(p) && !isUploaded(p) && !isPublished(p)) {
      alerts.push({
        id: `att-upload-${p.id}`,
        category: "APPROVED_AWAITING_UPLOAD",
        severity: "HIGH",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: "Approved creative is awaiting final asset upload.",
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: ownerName,
        dueDate: p.scheduledAt,
      });
    } else if (isUploaded(p) && !isPublished(p)) {
      alerts.push({
        id: `att-pub-${p.id}`,
        category: "UPLOADED_AWAITING_PUBLISH",
        severity: "HIGH",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: "Final asset uploaded; awaiting publication & live link.",
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: p.publisherId ? (userMap.get(p.publisherId) ?? "Publisher") : "Publisher",
        dueDate: p.scheduledAt,
      });
    }

    if (isPublished(p) && (!p.publishedUrl || !p.publicationProofUrl)) {
      alerts.push({
        id: `att-link-${p.id}`,
        category: "MISSING_PUBLICATION_LINKS",
        severity: "CRITICAL",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: "Marked published but missing live URL or screenshot proof.",
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: ownerName,
        dueDate: p.scheduledAt,
      });
    }

    if (p.clientApprovalStatus === "PENDING") {
      alerts.push({
        id: `att-client-${p.id}`,
        category: "CLIENT_APPROVALS_PENDING",
        severity: "MEDIUM",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: "Awaiting client approval decision.",
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: ownerName,
        dueDate: p.scheduledAt,
      });
    }

    if (p.needsRevision === "true" && p.scheduledAt && p.scheduledAt < todayStr) {
      alerts.push({
        id: `att-rev-${p.id}`,
        category: "OVERDUE_REVISIONS",
        severity: "CRITICAL",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: "Revision requested and past scheduled date.",
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: ownerName,
        dueDate: p.scheduledAt,
      });
    }

    if (p.scheduledAt && p.scheduledAt >= todayStr && p.scheduledAt <= soonDate && !isPublished(p)) {
      alerts.push({
        id: `att-due-${p.id}`,
        category: "DEADLINES_APPROACHING",
        severity: "MEDIUM",
        title: `${cName} — ${p.title || "Untitled"}`,
        subtitle: `Scheduled within 72 hours (${p.scheduledAt}) and not yet published.`,
        entityType: "CONTENT",
        entityId: p.id,
        actionUrl: "/content",
        responsibleName: ownerName,
        dueDate: p.scheduledAt,
      });
    }
  }

  for (const idea of scopedIdeas) {
    const cName = clientMap.get(idea.clientId)?.companyName ?? "Client";
    const ownerName = idea.assignedIdeatorId ? (userMap.get(idea.assignedIdeatorId) ?? "Unassigned") : "Unassigned";

    if (!refIdeaSet.has(idea.id)) {
      alerts.push({
        id: `att-ref-${idea.id}`,
        category: "MISSING_REFERENCES",
        severity: "MEDIUM",
        title: `${cName} — ${idea.title}`,
        subtitle: "Ideation entry has no references attached.",
        entityType: "IDEATION",
        entityId: idea.id,
        actionUrl: "/ideation",
        responsibleName: ownerName,
        dueDate: idea.proposedDate,
      });
    }

    if (["SUBMITTED_FOR_REVIEW", "UNDER_REVIEW", "RESUBMITTED"].includes(idea.status)) {
      alerts.push({
        id: `att-idea-app-${idea.id}`,
        category: "PENDING_IDEATION_APPROVAL",
        severity: "HIGH",
        title: `${cName} — ${idea.title}`,
        subtitle: "Ideation submitted and awaiting reviewer approval.",
        entityType: "IDEATION",
        entityId: idea.id,
        actionUrl: "/ideation",
        responsibleName: idea.reviewerId ? (userMap.get(idea.reviewerId) ?? "Reviewer") : "Reviewer",
        dueDate: idea.proposedDate,
      });
    }
  }

  for (const t of unassignedTasks) {
    alerts.push({
      id: `att-unassigned-${t.id}`,
      category: "UNASSIGNED_TASKS",
      severity: "MEDIUM",
      title: t.title,
      subtitle: "Active task has no assigned owner.",
      entityType: "TASK",
      entityId: t.id,
      actionUrl: "/tasks",
      responsibleName: "Unassigned",
      dueDate: t.dueDate ? istDate(t.dueDate) : null,
    });
  }

  for (const fail of outboxFailures) {
    alerts.push({
      id: `att-fail-${fail.id}`,
      category: "FAILED_WORKFLOW_OPERATIONS",
      severity: "CRITICAL",
      title: `Workflow Failure: ${fail.eventType}`,
      subtitle: fail.lastError || "Downstream workflow operation failed.",
      entityType: fail.entityType,
      entityId: fail.entityId,
      actionUrl: "/approvals",
      responsibleName: "Operations",
      dueDate: null,
    });
  }

  // Per-client commitment tracker
  const clientDeliveries = activeClients.map((c) => {
    const plan = plans.find((pl) => pl.clientId === c.id);
    const planTargets = (plan?.targets || {}) as Record<string, number>;
    let planned = Object.values(planTargets).reduce((s, v) => s + (Number(v) || 0), 0);
    if (planned === 0 && Array.isArray(c.deliverableQuotas)) {
      planned = c.deliverableQuotas.reduce((s, q) => s + (Number(q.monthlyQuota) || 0), 0);
    }

    const cIdeas = scopedIdeas.filter((i) => i.clientId === c.id);
    const cPosts = scopedPosts.filter((p) => p.clientId === c.id);
    const cActive = cPosts.filter((p) => p.status !== "CANCELLED");

    const ideated = cIdeas.length;
    const approved = cActive.filter(isCreativeApproved).length;
    const uploaded = cActive.filter(isUploaded).length;
    const scheduled = cActive.filter((p) => p.publishingStatus === "SCHEDULED").length;
    const published = cActive.filter(isPublished).length;
    const verified = cActive.filter((p) => isPublished(p) && isVerified(p)).length;
    const cancelled = cPosts.filter((p) => p.status === "CANCELLED").length;
    const remaining = Math.max(0, planned - published);
    const deliveryPct = planned > 0 ? Math.min(100, Math.round((published / planned) * 100)) : 0;
    const atRisk = planned > 0 && remaining > 0 && deliveryPct < 50;

    return {
      clientId: c.id,
      clientName: c.companyName,
      planned,
      ideated,
      approved,
      uploaded,
      scheduled,
      published,
      verified,
      cancelled,
      remaining,
      deliveryPct,
      atRisk,
    };
  });

  // Deliverable Truth Cards
  const deliverables = nonCancelledPosts.map((p) => {
    const cName = p.clientId ? (clientMap.get(p.clientId)?.companyName ?? "Client") : "Client";
    const creativeOk = isCreativeApproved(p);
    const uploadedOk = isUploaded(p);
    const publishedOk = isPublished(p);
    const verifiedOk = isVerified(p);

    let nextAction = "Editor/Designer must complete creative and submit for review.";
    let responsibleId = p.editorId || p.designerId || p.assigneeId || p.currentOwnerId;
    if (creativeOk && !uploadedOk && !publishedOk) {
      nextAction = "Upload final approved asset.";
      responsibleId = p.publisherId || p.editorId || p.assigneeId;
    } else if (uploadedOk && !publishedOk) {
      nextAction = "Publisher must publish the approved asset and submit the live link.";
      responsibleId = p.publisherId || p.assigneeId;
    } else if (publishedOk && !verifiedOk) {
      nextAction = "Verify live URL and publication proof.";
      responsibleId = p.approverId || p.currentOwnerId;
    } else if (verifiedOk) {
      nextAction = "Completed & verified.";
    }

    return {
      id: p.id,
      title: p.title || "Untitled Deliverable",
      clientId: p.clientId,
      clientName: cName,
      contentType: p.contentType || p.format || "POST",
      ideationStatus: p.ideaId ? "Approved" : "Direct",
      creativeStatus: creativeOk ? "Approved" : (p.internalApprovalStatus || p.approvalStatus || "Pending"),
      finalFileStatus: uploadedOk ? "Uploaded" : "Pending",
      publishingStatus: publishedOk ? "Published" : (p.publishingStatus || "Pending"),
      liveUrlStatus: p.publishedUrl ? "Available" : "Missing",
      liveUrl: p.publishedUrl || null,
      verificationStatus: p.verificationStatus || "UNVERIFIED",
      nextAction,
      responsibleName: responsibleId ? (userMap.get(responsibleId) ?? "Unassigned") : "Unassigned",
      dueDate: p.scheduledAt || null,
    };
  });

  return {
    month,
    kpis: {
      activeClients: activeClients.length,
      activeProjects: projectCount.active,
      totalPlanned,
      approvedContent,
      pendingIdeation,
      pendingReviews,
      approvedAwaitingUpload,
      uploadedAwaitingPublish,
      scheduledOverdue,
      publishedAndVerified,
      overdueTasks: taskCounts.overdue,
      blockedWork: taskCounts.blocked,
    },
    alerts,
    clientDeliveries,
    deliverables,
  };
}

// GET /api/delivery-truth/dashboard
// A chosen client must be one the caller may see. Without one, the figures cover every client they may see.
async function scopeToAccessibleClients(req: any, clientId?: string): Promise<string[] | null> {
  if (clientId && !isValidUUID(clientId)) throw createError("Invalid clientId format", 400);
  if (clientId && !canViewAllClients(req)) await assertClientAccess(req, clientId);
  return accessibleClientIds(req);
}

router.get("/dashboard", requireAnyPermission("reports.view", "content.view", "projects.view"), asyncHandler(async (req, res) => {
  const { month, clientId } = req.query as Record<string, string>;
  const visibleClientIds = await scopeToAccessibleClients(req, clientId);
  const data = await computeDeliveryTruth({ month, clientId, visibleClientIds });
  return res.json(data);
}));

// GET /api/delivery-truth/snapshots
router.get("/snapshots", requireAnyPermission("reports.view", "content.view"), asyncHandler(async (req, res) => {
  const { month, clientId } = req.query as Record<string, string>;
  const visibleClientIds = await scopeToAccessibleClients(req, clientId);
  const conds = [];
  // Agency-wide snapshots (no client) hold every client's figures, so they stay with all-client viewers.
  if (visibleClientIds) {
    if (visibleClientIds.length === 0) return res.json([]);
    conds.push(inArray(monthlyDeliverySnapshotsTable.clientId, visibleClientIds));
  }
  if (month) conds.push(eq(monthlyDeliverySnapshotsTable.month, month));
  if (clientId && isValidUUID(clientId)) conds.push(eq(monthlyDeliverySnapshotsTable.clientId, clientId));

  const rows = await db
    .select()
    .from(monthlyDeliverySnapshotsTable)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(monthlyDeliverySnapshotsTable.createdAt));

  return res.json(rows);
}));

// POST /api/delivery-truth/snapshots — Freeze an immutable monthly snapshot
router.post("/snapshots", requirePermission("approvals.manage"), validateBody(CreateDeliveryTruthSnapshotBody), asyncHandler(async (req, res) => {
  const { month, clientId } = req.body ?? {};
  const targetMonth = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))
    ? String(month)
    : monthIST();

  if (clientId && !isValidUUID(String(clientId))) {
    throw createError("Invalid clientId format", 400);
  }

  const snapshotPayload = await computeDeliveryTruth({
    month: targetMonth,
    clientId: clientId ? String(clientId) : undefined,
  });

  // One snapshot per client+month: re-freezing replaces the previous one instead of piling up rows.
  const clientCond = clientId
    ? eq(monthlyDeliverySnapshotsTable.clientId, String(clientId))
    : isNull(monthlyDeliverySnapshotsTable.clientId);
  const created = await db.transaction(async (tx) => {
    await tx
      .delete(monthlyDeliverySnapshotsTable)
      .where(and(eq(monthlyDeliverySnapshotsTable.month, targetMonth), clientCond));
    const [row] = await tx
      .insert(monthlyDeliverySnapshotsTable)
      .values({
        clientId: clientId ? String(clientId) : null,
        month: targetMonth,
        snapshotJson: snapshotPayload as unknown as Record<string, unknown>,
        generatedBy: (req as any).userId,
      })
      .returning();
    return row;
  });

  return res.status(201).json(created);
}));

export default router;
