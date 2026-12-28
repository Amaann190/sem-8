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
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requireAnyPermission, requirePermission } from "../middleware/auth";
import { isValidUUID } from "../lib/validation";
import { accessibleClientIds, canViewAllClients, assertClientAccess } from "../lib/clientAccess";
import { addDays, istDate, monthIST, todayIST } from "../lib/ist";
import { isTaskDone } from "../lib/statusConstants";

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

  const [allClients, allProjects, allTasks, allPosts, allIdeas, refs, allPlans, outboxFailures, users] = await Promise.all([
    db.select().from(clientsTable).where(isNull(clientsTable.deletedAt)),
    db.select().from(projectsTable).where(isNull(projectsTable.deletedAt)),
    db.select().from(tasksTable).where(isNull(tasksTable.deletedAt)),
    db.select().from(contentPostsTable),
    db.select().from(contentIdeasTable),
    db.select({ ideaId: ideaReferencesTable.ideaId }).from(ideaReferencesTable),
    db.select().from(monthlyContentPlansTable).where(eq(monthlyContentPlansTable.month, month)),
    db.select().from(workflowOutboxTable).where(eq(workflowOutboxTable.status, "FAILED")),
    db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable),
  ]);

  // null = every client. Otherwise everything below is limited to the caller's own clients.
  const visible = params.visibleClientIds ? new Set(params.visibleClientIds) : null;
  const seen = (id: string | null) => !visible || Boolean(id && visible.has(id));
  const clients = allClients.filter((c) => seen(c.id));
  const projects = allProjects.filter((p) => seen(p.clientId));
  const visibleProjectIds = new Set(projects.map((p) => p.id));
  const tasks = visible ? allTasks.filter((t) => t.projectId && visibleProjectIds.has(t.projectId)) : allTasks;
  const posts = allPosts.filter((p) => seen(p.clientId));
  const ideas = allIdeas.filter((i) => seen(i.clientId));
  const plans = allPlans.filter((p) => seen(p.clientId));

  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const refIdeaSet = new Set(refs.map((r) => r.ideaId));

  const todayStr = todayIST();
  const soonDate = addDays(todayStr, 3);

  const scopedPosts = posts.filter((p) => {
    if (clientFilter && p.clientId !== clientFilter) return false;
    // A post belongs to one month only: its post date, else the day it was published. Undated ones count in none.
    const day = p.scheduledAt ? String(p.scheduledAt) : p.publishedAt ? istDate(p.publishedAt) : "";
    return day.startsWith(month);
  });

  const scopedIdeas = ideas.filter((i) => {
    if (clientFilter && i.clientId !== clientFilter) return false;
    if (i.month !== month) return false;
    return true;
  });

  const activeClients = clients.filter((c) => c.status === "ACTIVE" && (!clientFilter || c.id === clientFilter));
  const activeProjects = projects.filter((p) => p.status !== "COMPLETED" && (!clientFilter || p.clientId === clientFilter));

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

  // When a client is selected, task numbers and alerts cover only that client's projects.
  const clientProjectIds = new Set(projects.filter((p) => p.clientId === clientFilter).map((p) => p.id));
  const scopedTasks = clientFilter ? tasks.filter((t) => t.projectId && clientProjectIds.has(t.projectId)) : tasks;
  const isOpenTask = (t: typeof tasks[number]) => !isTaskDone(t.status) && t.status !== "CANCELLED";
  const overdueTasks = scopedTasks.filter((t) => t.dueDate && istDate(t.dueDate) < todayStr && isOpenTask(t)).length;
  const blockedWork = scopedTasks.filter((t) => t.status === "BLOCKED").length;

  // Total planned from monthly_content_plans or client deliverableQuotas
  let totalPlanned = 0;
  for (const plan of plans) {
    if (clientFilter && plan.clientId !== clientFilter) continue;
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

  for (const t of scopedTasks) {
    if (!t.assigneeId && isOpenTask(t)) {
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
  }

  // Outbox failures are not tied to a client, so they only belong on the agency-wide view.
  for (const fail of clientFilter || visible ? [] : outboxFailures) {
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
      activeProjects: activeProjects.length,
      totalPlanned,
      approvedContent,
      pendingIdeation,
      pendingReviews,
      approvedAwaitingUpload,
      uploadedAwaitingPublish,
      scheduledOverdue,
      publishedAndVerified,
      overdueTasks,
      blockedWork,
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
router.post("/snapshots", requirePermission("approvals.manage"), asyncHandler(async (req, res) => {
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
