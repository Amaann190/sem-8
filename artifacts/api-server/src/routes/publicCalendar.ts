import { Router } from "express";
import { db } from "@workspace/db";
import {
  AcceptPublicProposalBody,
  ApprovePublicCalendarPostBody,
  PinPublicCalendarCommentBody,
  RejectPublicCalendarPostBody,
  RequestPublicCalendarChangesBody,
  SubmitPublicCalendarIdeaBody,
} from "@workspace/api-zod";
import {
  clientCalendarSharesTable,
  contentPostsTable,
  clientsTable,
  tasksTable,
  proposalsTable,
  invoicesTable,
  quotationsTable,
  quotationItemsTable,
  agencySettings,
  projectsTable,
  projectMilestonesTable,
} from "@workspace/db/schema";
import { eq, and, desc, asc, inArray, notInArray, isNull, sql } from "drizzle-orm";
import { NotificationService } from "../services/notificationService";
import { validateBody } from "../middleware/validate";
import { logger, notificationLogger } from "../lib/logger";
import { safeHttpUrl } from "../lib/htmlSafety";
import { getCompanySettings } from "../lib/companySettings";
import { allocateDocumentNumber } from "../lib/documentNumbers";
import { childRows, runTotals } from "../lib/financeDocs";
import { lineItemsJson, resolveGstType, round2, todayIST, toNumber } from "../lib/money";
import { findPostForUpdate, ownerForStage, sendBackChanges, updatePost, type ContentPost } from "../lib/contentMoves";
import { appendComment } from "../lib/contentComments";
import { priceProposalSelection, ProposalSelectionError, type PricedProposal } from "../lib/proposalPricing";

const router = Router();

function getParam(val: unknown): string {
  if (Array.isArray(val)) return String(val[0] || "");
  return val ? String(val) : "";
}

function getQueryParam(val: unknown): string | undefined {
  if (Array.isArray(val)) return val[0] ? String(val[0]) : undefined;
  return val ? String(val) : undefined;
}

/**
 * Resolves a share link from the unguessable share token in the URL path ONLY.
 * Share row ids, post ids and ?token= query values are not credentials and are never accepted.
 */
async function getValidShare(rawToken: string, _queryToken?: string) {
  const token = (rawToken || "").trim();
  if (!token || token.length > 128) {
    return { error: "Share token is required", status: 400 };
  }

  const [share] = await db
    .select()
    .from(clientCalendarSharesTable)
    .where(eq(clientCalendarSharesTable.shareToken, token));

  if (!share) {
    return { error: "Share link not found", status: 404 };
  }

  if (share.isRevoked === "true") {
    return { error: "This share link has been disabled or revoked", status: 410 };
  }

  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return { error: "This share link has expired", status: 410 };
  }

  // A soft-deleted client's share links stop working.
  const [liveClient] = await db
    .select({ id: clientsTable.id })
    .from(clientsTable)
    .where(and(eq(clientsTable.id, share.clientId), isNull(clientsTable.deletedAt)));
  if (!liveClient) {
    return { error: "Share link not found", status: 404 };
  }

  return { share };
}

// Never shown on a shared calendar: internal production stages and cancelled posts.
const INTERNAL_ONLY_STATUSES = ["SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "CANCELLED"];
const CLIENT_PLATFORMS = ["INSTAGRAM", "FACEBOOK", "LINKEDIN", "X", "TIKTOK", "YOUTUBE", "PINTEREST", "TWITTER"];
const CLIENT_CONTENT_TYPES = ["POST", "REEL", "STORY", "CAROUSEL", "VIDEO", "SHORTS"];

/**
 * A client may decide only on a post that is IN_REVIEW and already passed the manager's approval. Anything
 * earlier is not ready, and anything later (approved, scheduled, published) is never pulled back by the link.
 */
function canClientReview(p: { status?: string | null; internalApprovalStatus?: string | null }) {
  return p.status === "IN_REVIEW" && p.internalApprovalStatus === "APPROVED";
}

/** A post the client sent back stays on their calendar with their own feedback while the team reworks it. */
function isClientRework(p: { status?: string | null; internalApprovalStatus?: string | null; approvalStatus?: string | null }) {
  return p.status === "PRODUCTION" && p.internalApprovalStatus === "APPROVED" && ["REJECTED", "NEEDS_CHANGES"].includes(p.approvalStatus ?? "");
}

const isShownToClient = (p: Parameters<typeof isClientRework>[0]) =>
  !INTERNAL_ONLY_STATUSES.includes(String(p.status || "").toUpperCase()) || isClientRework(p);

const NOT_REVIEWABLE = "This item is not ready for client review";
const POST_CHANGED = "This post changed after you opened it. Please look at the new version, then decide.";
const BAD_VERSION = "version must be the version number of the post you opened";
const PORTAL_LINK_INVALID = "This portal link is not valid. Please ask your account manager for a new one.";

/** The version of the post the client was looking at, when the page sent it (null: not a version number). */
function seenVersion(req: { body?: any }): number | null | undefined {
  const version = req.body?.version;
  if (version === undefined) return undefined;
  return Number.isInteger(version) ? version : null;
}

/** Why the client's decision cannot be taken: the post is not up for review, or it is not the version they looked at. */
function decisionRefusal(post: ContentPost, seen: number | undefined) {
  if (!canClientReview(post)) return { error: NOT_REVIEWABLE };
  if (seen !== undefined && seen !== post.version) return { error: POST_CHANGED, code: "VERSION_CONFLICT" };
  return null;
}

/** Trims and cuts text. An emoji cut in half at the end is dropped: Postgres refuses half of one in a JSON column. */
function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, "") : "";
}

/** A number, or a number written as text; anything else is null. Number() itself throws on some objects. */
function numberOrNull(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Allow-listed view of a content post for clients: no internal owners, scripts-in-progress or stamps. */
function publicPost(p: any) {
  return {
    id: p.id,
    clientId: p.clientId,
    title: p.title,
    caption: p.caption,
    platform: p.platform,
    contentType: p.contentType,
    format: p.format,
    // The team's production stage is not the client's business: a post being reworked for them reads as in review.
    status: isClientRework(p) ? "IN_REVIEW" : p.status,
    approvalStatus: p.approvalStatus,
    scheduledAt: p.scheduledAt,
    mediaUrls: p.mediaUrls,
    mediaFiles: p.mediaFiles,
    assetsLink: p.assetsLink,
    coverImageUrl: p.coverImageUrl,
    ideation: p.ideation,
    script: p.script,
    // The same column holds the manager's private note to the team; only the client's own feedback is returned.
    rejectionNote:
      p.internalApprovalStatus === "APPROVED" && ["REJECTED", "NEEDS_CHANGES"].includes(p.approvalStatus)
        ? p.rejectionNote
        : null,
    needsRevision: p.needsRevision,
    version: p.version,
    canReview: canClientReview(p),
  };
}

/**
 * Stores the client's decision, or answers why it cannot be taken. The post is locked while it is checked, and its
 * task moves in the same transaction. There is no signed-in actor.
 */
function decideAsClient(postId: string, clientId: string, seen: number | undefined, changes: (post: ContentPost) => Record<string, unknown>, taskNote?: string) {
  return db.transaction(async (tx) => {
    const post = await findPostForUpdate(tx, postId);
    if (!post || post.clientId !== clientId) return { refusal: { error: NOT_REVIEWABLE } };
    const refusal = decisionRefusal(post, seen);
    if (refusal) return { refusal };
    const maker = ownerForStage("PRODUCTION", post);
    const rework = taskNote === undefined ? {} : { priority: "URGENT", assignmentNote: taskNote, ...(maker ? { assigneeId: maker } : {}) };
    return { post: await updatePost(tx, post, changes(post), null, rework) };
  });
}

// ─── GET Client Shared Calendar ──────────────────────────────
router.get(["/calendar/:shareToken", "/content/:shareToken", "/content-calendar/:shareToken"], async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const queryToken = getQueryParam(req.query.token);
    const result = await getValidShare(shareToken, queryToken);

    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;

    const [client] = await db
      .select({
        id: clientsTable.id,
        companyName: clientsTable.companyName,
        logoUrl: clientsTable.logoUrl,
      })
      .from(clientsTable)
      .where(eq(clientsTable.id, share.clientId));

    const allPosts = await db
      .select()
      .from(contentPostsTable)
      .where(eq(contentPostsTable.clientId, share.clientId));
    const posts = allPosts
      .filter(isShownToClient)
      .map(publicPost);

    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      label: share.label || `${client?.companyName || "Client"} Content Calendar`,
      clientId: share.clientId,
      clientName: client?.companyName || "Client",
      clientLogo: client?.logoUrl || null,
      expiresAt: share.expiresAt,
      posts,
    });
  } catch (err) {
    return next(err);
  }
});

// Every POST below checks the body before the token is looked up, so a refused body gets the same answer whether the
// link exists or not.

// ─── Approve Post ──────────────────────────────────────────────
router.post(["/calendar/:shareToken/approve/:postId", "/content/:shareToken/approve/:postId", "/content-calendar/:shareToken/approve/:postId"], validateBody(ApprovePublicCalendarPostBody, BAD_VERSION), async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const postId = getParam(req.params.postId);
    const queryToken = getQueryParam(req.query.token);
    const result = await getValidShare(shareToken, queryToken);
    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;

    const [post] = await db
      .select()
      .from(contentPostsTable)
      .where(and(eq(contentPostsTable.id, postId), eq(contentPostsTable.clientId, share.clientId)));

    if (!post) {
      return res.status(404).json({ error: "Content item not found" });
    }

    const seen = seenVersion(req);
    if (seen === null) return res.status(400).json({ error: BAD_VERSION });
    const refusal = decisionRefusal(post, seen);
    if (refusal) return res.status(409).json(refusal);

    const decision = await decideAsClient(postId, share.clientId, seen, () => ({
      status: "ADMIN_APPROVED",
      approvalStatus: "APPROVED",
      approvedBy: null,
      approvedAt: new Date(),
      rejectionNote: null,
      needsRevision: "false",
    }));
    if (decision.refusal) return res.status(409).json(decision.refusal);

    // Notify agency team
    const [client] = await db.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, share.clientId));
    const clientName = client?.companyName || "Client";
    const postTitle = post.title || post.caption?.slice(0, 30) || "Scheduled Post";
    const nowFormatted = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

    NotificationService.notifyAdminsAndManagers({
      title: `Content Approved - ${clientName}`,
      message: `${clientName} approved "${postTitle}".\nAction: ✓ Approved by Client\nDate: ${nowFormatted}`,
      type: "CONTENT",
      priority: "MEDIUM",
      actionUrl: `/content?postId=${postId}`,
      referenceId: postId,
      referenceType: "CONTENT",
    }).catch((err) => notificationLogger.error({ err }, "Error notifying team of content approval"));

    return res.json(publicPost(decision.post));
  } catch (err) {
    return next(err);
  }
});

// ─── Reject Post ──────────────────────────────────────────────
router.post(["/calendar/:shareToken/reject/:postId", "/content/:shareToken/reject/:postId", "/content-calendar/:shareToken/reject/:postId"], validateBody(RejectPublicCalendarPostBody), async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const postId = getParam(req.params.postId);
    const queryToken = getQueryParam(req.query.token);
    const { reason } = (req.body || {}) as { reason?: string };

    const result = await getValidShare(shareToken, queryToken);
    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;

    const [post] = await db
      .select()
      .from(contentPostsTable)
      .where(and(eq(contentPostsTable.id, postId), eq(contentPostsTable.clientId, share.clientId)));

    if (!post) {
      return res.status(404).json({ error: "Content item not found" });
    }

    const seen = seenVersion(req);
    if (seen === null) return res.status(400).json({ error: BAD_VERSION });
    const refusal = decisionRefusal(post, seen);
    if (refusal) return res.status(409).json(refusal);
    const rejectionNote = clip(reason, 1000) || "Rejected by client";

    const decision = await decideAsClient(
      postId,
      share.clientId,
      seen,
      (current) => ({ ...sendBackChanges(current), approvalStatus: "REJECTED", rejectionNote }),
      `[Client Rejection]: ${rejectionNote}`,
    );
    if (decision.refusal) return res.status(409).json(decision.refusal);

    if (post.assigneeId) {
      NotificationService.createNotification({
        userId: post.assigneeId,
        title: `Client Rejected: ${post.title || "Content Post"}`,
        message: rejectionNote,
        type: "CONTENT",
        priority: "URGENT",
        actionUrl: `/content?postId=${postId}`,
        referenceId: postId,
        referenceType: "CONTENT",
      }).catch(() => {});
    }

    // Notify agency team
    const [client] = await db.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, share.clientId));
    const clientName = client?.companyName || "Client";
    const postTitle = post.title || post.caption?.slice(0, 30) || "Scheduled Post";
    const nowFormatted = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

    NotificationService.notifyAdminsAndManagers({
      title: `Content Rejected - ${clientName}`,
      message: `${clientName} rejected "${postTitle}".\nAction: Content Rejected\nReason: "${rejectionNote}"\nDate: ${nowFormatted}`,
      type: "CONTENT",
      priority: "HIGH",
      actionUrl: `/content?postId=${postId}`,
      referenceId: postId,
      referenceType: "CONTENT",
    }).catch((err) => notificationLogger.error({ err }, "Error notifying team of content rejection"));

    return res.json(publicPost(decision.post));
  } catch (err) {
    return next(err);
  }
});

// ─── Request Changes ──────────────────────────────────────────
router.post(["/calendar/:shareToken/request-changes/:postId", "/content/:shareToken/request-changes/:postId", "/content-calendar/:shareToken/request-changes/:postId"], validateBody(RequestPublicCalendarChangesBody), async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const postId = getParam(req.params.postId);
    const queryToken = getQueryParam(req.query.token);
    const {
      subject: rawSubject,
      category: rawCategory,
      description: rawDescription,
      priority: rawPriority,
      attachmentUrl: rawAttachmentUrl,
    } = (req.body || {}) as {
      subject?: string;
      category?: string;
      description?: string;
      priority?: string;
      attachmentUrl?: string;
    };

    const result = await getValidShare(shareToken, queryToken);
    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;

    const [post] = await db
      .select()
      .from(contentPostsTable)
      .where(and(eq(contentPostsTable.id, postId), eq(contentPostsTable.clientId, share.clientId)));

    if (!post) {
      return res.status(404).json({ error: "Content item not found" });
    }

    const seen = seenVersion(req);
    if (seen === null) return res.status(400).json({ error: BAD_VERSION });
    const refusal = decisionRefusal(post, seen);
    if (refusal) return res.status(409).json(refusal);
    const subject = clip(rawSubject, 200);
    const description = clip(rawDescription, 2000);
    const category = clip(rawCategory, 50);
    const priority = clip(rawPriority, 20).toUpperCase();
    const attachmentUrl = rawAttachmentUrl ? safeHttpUrl(rawAttachmentUrl) : null;
    if (rawAttachmentUrl && !attachmentUrl) {
      return res.status(400).json({ error: "attachmentUrl must be a valid http(s) URL" });
    }

    const commentText = `[CLIENT REVISION REQUEST - ${category ? category.toUpperCase() : "GENERAL"} - ${priority || "NORMAL"}]\nSubject: ${subject || "Revision Requested"}\nDescription: ${description || "No details provided"}${attachmentUrl ? `\nAttachment: ${attachmentUrl}` : ""}`;

    const newComment = {
      id: crypto.randomUUID(),
      userId: null as string | null,
      comment: commentText,
      createdAt: new Date().toISOString(),
    };

    // The post goes back to production and its task reopens in the Task Board with URGENT priority.
    const decision = await decideAsClient(
      postId,
      share.clientId,
      seen,
      (current) => ({
        ...sendBackChanges(current),
        approvalStatus: "NEEDS_CHANGES",
        rejectionNote: `${subject || "Revision"}: ${description || ""}`,
        comments: appendComment(newComment),
      }),
      `[Client Revision Request]: ${subject || "Revision"}: ${description || ""}`,
    );
    if (decision.refusal) return res.status(409).json(decision.refusal);

    // Notify agency team
    const [client] = await db.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, share.clientId));
    const clientName = client?.companyName || "Client";
    const postTitle = post.title || post.caption?.slice(0, 30) || "Scheduled Post";
    const nowFormatted = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

    // Instant high-priority notification to assigned designer/editor
    if (post.assigneeId) {
      NotificationService.createNotification({
        userId: post.assigneeId,
        title: `🚨 Client Revision Requested: ${postTitle}`,
        message: `${clientName} requested changes: ${subject || "Revision"} - ${description || ""}`,
        type: "CONTENT",
        priority: "URGENT",
        actionUrl: `/content?postId=${postId}`,
        referenceId: postId,
        referenceType: "CONTENT",
      }).catch(() => {});
    }

    NotificationService.notifyAdminsAndManagers({
      title: `Client Requested Revision - ${clientName}`,
      message: `${clientName} requested changes on "${postTitle}".\nAction: Client Revision Requested (${category || "General"})\nSubject: ${subject || "Revision Requested"}\nReason: "${description || "No details provided"}"\nDate: ${nowFormatted}`,
      type: "CONTENT",
      priority: priority === "URGENT" ? "URGENT" : "HIGH",
      actionUrl: `/content?postId=${postId}`,
      referenceId: postId,
      referenceType: "CONTENT",
    }).catch((err) => notificationLogger.error({ err }, "Error notifying team of change request"));

    return res.json(publicPost(decision.post));
  } catch (err) {
    return next(err);
  }
});

// ─── Submit Content Idea ─────────────────────────────────────
router.post(["/calendar/:shareToken/ideas", "/content/:shareToken/ideas", "/content-calendar/:shareToken/ideas"], validateBody(SubmitPublicCalendarIdeaBody), async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const queryToken = getQueryParam(req.query.token);
    const { title, description, platform, contentType, category } = (req.body || {}) as {
      title?: string;
      description?: string;
      platform?: string;
      contentType?: string;
      category?: string;
    };

    const ideaTitle = clip(title, 200);
    if (!ideaTitle) {
      return res.status(400).json({ error: "Idea title is required" });
    }

    const result = await getValidShare(shareToken, queryToken);
    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;
    const wantedPlatform = clip(platform, 20).toUpperCase();
    const wantedType = clip(contentType, 20).toUpperCase();

    const [newPost] = await db
      .insert(contentPostsTable)
      .values({
        clientId: share.clientId,
        title: ideaTitle,
        caption: clip(description, 2000) || null,
        ideation: clip(description, 2000) || null,
        status: "IDEA",
        approvalStatus: "PENDING",
        platform: CLIENT_PLATFORMS.includes(wantedPlatform) ? wantedPlatform : "INSTAGRAM",
        contentType: CLIENT_CONTENT_TYPES.includes(wantedType) ? wantedType : "POST",
        format: clip(category, 50) || "CLIENT_IDEA",
      })
      .returning();

    // Notify agency team
    const [client] = await db.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, share.clientId));
    const clientName = client?.companyName || "Client";

    NotificationService.notifyAdminsAndManagers({
      title: "New Client Content Idea",
      message: `${clientName} submitted a new content idea: "${ideaTitle}"`,
      type: "CONTENT",
      priority: "MEDIUM",
      actionUrl: "/content",
      referenceId: newPost.id,
      referenceType: "CONTENT",
    }).catch((err) => notificationLogger.error({ err }, "Error notifying team of content idea"));

    return res.status(201).json(publicPost(newPost));
  } catch (err) {
    return next(err);
  }
});

// ─── Public Frame.io-Style Pin Comment on Video/Image ───────────
router.post(["/calendar/:shareToken/posts/:postId/pin-comment", "/content/:shareToken/posts/:postId/pin-comment", "/content-calendar/:shareToken/posts/:postId/pin-comment"], validateBody(PinPublicCalendarCommentBody), async (req, res, next) => {
  try {
    const shareToken = getParam(req.params.shareToken);
    const postId = getParam(req.params.postId);
    const queryToken = getQueryParam(req.query.token);
    const { comment, timestampSec, frameCoordX, frameCoordY, authorName } = req.body || {};

    const commentText = clip(comment, 2000);
    if (!commentText) {
      return res.status(400).json({ error: "Comment text is required" });
    }

    const result = await getValidShare(shareToken, queryToken);
    if ("error" in result) {
      return res.status(result.status).json({ error: result.error });
    }

    const { share } = result;
    const [post] = await db
      .select()
      .from(contentPostsTable)
      .where(and(eq(contentPostsTable.id, postId), eq(contentPostsTable.clientId, share.clientId)));

    // A post the calendar hides answers like an unknown one: no comments on it, and no hint that it exists.
    if (!post || !isShownToClient(post)) {
      return res.status(404).json({ error: "Content item not found" });
    }

    const newComment = {
      id: crypto.randomUUID(),
      userId: null as string | null,
      authorName: clip(authorName, 80) || "Client Reviewer",
      comment: commentText,
      timestampSec: numberOrNull(timestampSec),
      frameCoordX: numberOrNull(frameCoordX),
      frameCoordY: numberOrNull(frameCoordY),
      createdAt: new Date().toISOString(),
    };

    await db
      .update(contentPostsTable)
      .set({ comments: appendComment(newComment) as any })
      .where(eq(contentPostsTable.id, postId));

    return res.status(201).json({ success: true, comment: newComment });
  } catch (err) {
    return next(err);
  }
});

// ─── Public Client Portal (Deliverables, Content, Projects, Invoices) ───
router.get(["/portal/:token", "/client-portal/:token"], async (req, res, next) => {
  try {
    const token = String(req.params.token || "").trim();
    if (!token || token.length > 128) {
      return res.status(404).json({ error: PORTAL_LINK_INVALID });
    }
    const [client] = await db
      .select()
      .from(clientsTable)
      .where(and(eq(clientsTable.portalToken, token), isNull(clientsTable.deletedAt)));

    if (!client) {
      return res.status(404).json({ error: PORTAL_LINK_INVALID });
    }
    if (client.portalTokenExpiresAt && new Date(client.portalTokenExpiresAt) < new Date()) {
      return res.status(410).json({ error: "This portal link has expired. Please ask your account manager for a new one." });
    }

    // 1. Content posts (the same client-safe view as the shared calendar)
    const allPosts = await db
      .select()
      .from(contentPostsTable)
      .where(eq(contentPostsTable.clientId, client.id))
      .orderBy(asc(contentPostsTable.scheduledAt));
    const posts = allPosts
      .filter(isShownToClient)
      .map(publicPost);

    // 2. Projects & Milestones (allow-listed columns only)
    const projectRows = await db
      .select()
      .from(projectsTable)
      .where(and(eq(projectsTable.clientId, client.id), isNull(projectsTable.deletedAt)))
      .orderBy(desc(projectsTable.createdAt));
    const projects = projectRows.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      description: p.description,
      startDate: p.startDate,
      dueDate: p.dueDate,
      completionPercentage: p.completionPercentage,
    }));

    const projectIds = projects.map(p => p.id);
    let milestones: any[] = [];
    if (projectIds.length > 0) {
      const milestoneRows = await db
        .select()
        .from(projectMilestonesTable)
        .where(inArray(projectMilestonesTable.projectId, projectIds))
        .orderBy(asc(projectMilestonesTable.orderIndex));
      milestones = milestoneRows.map((m) => ({
        id: m.id,
        projectId: m.projectId,
        title: m.title,
        description: m.description,
        status: m.status,
        dueDate: m.dueDate,
        completedAt: m.completedAt,
      }));
    }

    // 3. Proposals
    const proposalRows = await db
      .select()
      .from(proposalsTable)
      .where(and(
        eq(proposalsTable.clientId, client.id),
        isNull(proposalsTable.deletedAt),
        notInArray(proposalsTable.status, ["DRAFT", "REVOKED"]),
      ))
      .orderBy(desc(proposalsTable.createdAt));
    const proposals = proposalRows.map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      value: p.value,
      validUntil: p.validUntil,
      signedAt: p.signedAt,
      createdAt: p.createdAt,
    }));

    // 4. Invoices
    const invoices = await db
      .select({
        id: invoicesTable.id,
        number: invoicesTable.number,
        invoiceType: invoicesTable.invoiceType,
        status: invoicesTable.status,
        paymentStatus: invoicesTable.paymentStatus,
        invoiceDate: invoicesTable.invoiceDate,
        dueDate: invoicesTable.dueDate,
        subtotal: invoicesTable.subtotal,
        taxAmount: invoicesTable.taxAmount,
        total: invoicesTable.total,
        currency: invoicesTable.currency,
        // Table names are written out: in a single-table select drizzle drops them from interpolated columns.
        paidAmount: sql<string>`COALESCE((SELECT SUM(p.amount + COALESCE(p.tds_amount, 0)) FROM payments p WHERE p.invoice_id = "invoices"."id" AND p.deleted_at IS NULL AND p.status = 'SUCCESS'), 0)`,
      })
      .from(invoicesTable)
      // Only issued invoices: drafts, cancelled and deleted ones are internal.
      .where(and(
        eq(invoicesTable.clientId, client.id),
        isNull(invoicesTable.deletedAt),
        notInArray(invoicesTable.status, ["DRAFT", "CANCELLED"]),
      ))
      .orderBy(desc(invoicesTable.createdAt));

    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      client: {
        id: client.id,
        companyName: client.companyName,
        contactPerson: client.contactPerson,
        email: client.email,
        phone: client.phone,
        category: client.category,
        brandKit: client.brandKit || {},
        deliverableQuotas: client.deliverableQuotas || [],
        monthlyRetainer: client.monthlyRetainer || 0,
      },
      posts,
      projects,
      milestones,
      proposals,
      invoices: invoices.map((inv) => {
        const paidAmount = toNumber(inv.paidAmount, 0);
        return { ...inv, paidAmount, balanceDue: round2(Math.max(0, toNumber(inv.total, 0) - paidAmount)) };
      }),
    });
  } catch (err) {
    return next(err);
  }
});

// ─── Public Interactive Web Proposal & E-Signature ───────────────
// Proposals are addressed ONLY by their random share token (never by the database id).
const SIGNABLE_PROPOSAL_STATUSES = ["DRAFT", "SENT"];

async function findProposalByShareToken(rawToken: unknown) {
  const token = String(rawToken || "").trim();
  if (!token || token.length > 128) return null;
  const [proposal] = await db
    .select()
    .from(proposalsTable)
    .where(and(eq(proposalsTable.shareToken, token), isNull(proposalsTable.deletedAt)));
  return proposal || null;
}

/** A proposal is good through the whole of its "valid until" day (IST). */
const isProposalExpired = (validUntil: string | null) => Boolean(validUntil) && validUntil!.slice(0, 10) < todayIST();
const EXPIRED_PROPOSAL = "This proposal has expired. Please ask the agency for an updated one.";

router.get(["/proposals/:token", "/proposal/:token"], async (req, res, next) => {
  try {
    const proposal = await findProposalByShareToken(req.params.token);

    if (!proposal || proposal.status === "REVOKED") {
      return res.status(404).json({ error: "Proposal not found or link expired" });
    }

    let client = null;
    if (proposal.clientId) {
      const [c] = await db.select({ companyName: clientsTable.companyName, contactPerson: clientsTable.contactPerson, email: clientsTable.email }).from(clientsTable).where(eq(clientsTable.id, proposal.clientId));
      client = c || null;
    }

    const [taxRow] = await db.select({ taxPercent: agencySettings.taxPercent }).from(agencySettings).where(eq(agencySettings.id, "default"));
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      // GST rate the accepted quotation will use (Settings > Tax), so the page never has to guess one
      taxPercent: taxRow?.taxPercent != null ? toNumber(taxRow.taxPercent, 18) : 18,
      id: proposal.id,
      title: proposal.title,
      status: proposal.status,
      template: proposal.template,
      value: proposal.value,
      validUntil: proposal.validUntil,
      expired: !proposal.signedAt && isProposalExpired(proposal.validUntil),
      scope: proposal.scope,
      deliverables: proposal.deliverables,
      timeline: proposal.timeline,
      createdAt: proposal.createdAt,
      clientName: client?.companyName || "Client",
      pricingTiers: proposal.pricingTiers || [],
      optionalAddOns: proposal.optionalAddOns || [],
      selectedTierId: proposal.selectedTierId || null,
      selectedAddOnIds: proposal.selectedAddOnIds || [],
      signatureName: proposal.signatureName || null,
      signedAt: proposal.signedAt || null,
    });
  } catch (err) {
    return next(err);
  }
});

router.post(["/proposals/:token/accept", "/proposals/:token/sign"], validateBody(AcceptPublicProposalBody), async (req, res, next) => {
  try {
    const { signatureName, selectedTierId, selectedAddOnIds = [] } = req.body || {};

    const signer = clip(signatureName, 120);
    if (!signer) {
      return res.status(400).json({ error: "Full signature name is required to accept" });
    }

    const proposal = await findProposalByShareToken(req.params.token);
    if (!proposal || proposal.status === "REVOKED") {
      return res.status(404).json({ error: "Proposal not found" });
    }
    if (proposal.signedAt || !SIGNABLE_PROPOSAL_STATUSES.includes(String(proposal.status || "DRAFT"))) {
      return res.status(409).json({ error: "This proposal has already been signed or is no longer open for signature" });
    }

    if (isProposalExpired(proposal.validUntil)) {
      return res.status(409).json({ error: EXPIRED_PROPOSAL });
    }

    // The chosen tier and add-ons must exist on this proposal, and the accepted price comes from the proposal's
    // own tiers and add-ons (tier price + add-ons, or the proposal value when it has no tiers), never from the request.
    let priced: PricedProposal;
    try {
      priced = priceProposalSelection(proposal, selectedTierId, selectedAddOnIds);
    } catch (err) {
      if (err instanceof ProposalSelectionError) return res.status(400).json({ error: err.message });
      throw err;
    }
    const addOnIds = priced.addOnIds;

    const now = new Date();

    // One transaction: only one request can move the proposal from open to signed, and the quotation it
    // produces (once, only when the accepted selection has a real price) is created or rolled back with it.
    const totalAmount = priced.subtotal;
    const updated = await db.transaction(async (tx) => {
      const [signed] = await tx
        .update(proposalsTable)
        .set({
          status: "APPROVED",
          signatureName: signer,
          signedAt: now,
          selectedTierId: priced.tierId ?? proposal.selectedTierId,
          selectedAddOnIds: addOnIds,
          // the value the client actually accepted (pre-tax)
          value: totalAmount > 0 ? totalAmount : proposal.value,
          updatedAt: now,
        })
        .where(and(
          eq(proposalsTable.id, proposal.id),
          isNull(proposalsTable.signedAt),
          inArray(proposalsTable.status, SIGNABLE_PROPOSAL_STATUSES),
          sql`(coalesce(${proposalsTable.validUntil}, '') = '' OR left(${proposalsTable.validUntil}, 10) >= ${todayIST()})`,
        ))
        .returning();
      if (!signed) return null;

      if (totalAmount > 0) {
        let clientName = "Client";
        if (proposal.clientId) {
          const [c] = await tx.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, proposal.clientId));
          clientName = c?.companyName || clientName;
        }
        const [settingsRow] = await tx.select({ taxPercent: agencySettings.taxPercent }).from(agencySettings).where(eq(agencySettings.id, "default"));
        const taxRate = settingsRow?.taxPercent != null ? toNumber(settingsRow.taxPercent, 18) : 18;
        const company = await getCompanySettings();
        const totals = runTotals({
          items: priced.items.map((i) => ({ description: i.description, qty: i.qty, unitPrice: i.unitPrice, taxPercent: taxRate })),
          discount: 0,
          discountType: "FIXED",
          gstType: resolveGstType({ companyState: company.state, companyStateCode: company.stateCode, companyGstin: company.gstin, placeOfSupply: null, clientGstin: null }),
        });
        const today = todayIST();
        const alloc = await allocateDocumentNumber(tx, { kind: "QUOTATION", date: today });
        const [quotation] = await tx.insert(quotationsTable).values({
          number: alloc.number,
          financialYear: alloc.financialYear,
          clientId: proposal.clientId,
          clientName,
          quotationDate: today,
          status: "APPROVED",
          currency: "INR",
          gstType: totals.gstType,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          cgstAmount: totals.cgst,
          sgstAmount: totals.sgst,
          igstAmount: totals.igst,
          discountAmount: totals.discountAmount,
          total: totals.total,
          lineItems: lineItemsJson(totals) as any,
          notes: `Auto-generated quotation from approved interactive proposal "${proposal.title}" (accepted selection: ${priced.items.map((i) => i.description).join("; ")}) signed by ${signer} (IP ${req.ip || "unknown"}, ${now.toISOString()}).`,
        } as any).returning();
        if (totals.lines.length > 0) await tx.insert(quotationItemsTable).values(childRows(totals, "quotationId", quotation.id) as any);
      } else {
        logger.warn({ proposalId: proposal.id }, "Proposal signed without a value; no quotation was auto-created");
      }
      return signed;
    });

    if (!updated) {
      return res.status(409).json({ error: "This proposal has already been signed or is no longer open for signature" });
    }
    logger.info({ proposalId: proposal.id, signer, ip: req.ip, at: now.toISOString() }, "[publicProposal] Proposal signed");

    // Notify agency team
    NotificationService.notifyAdminsAndManagers({
      title: "🎉 Proposal Accepted & Digitally Signed!",
      message: `"${proposal.title}" was approved & signed by ${signer}.`,
      type: "FINANCE",
      priority: "URGENT",
      actionUrl: `/proposals`,
      referenceId: proposal.id,
      referenceType: "PROPOSAL",
    }).catch(() => {});

    return res.json({
      success: true,
      message: "Proposal accepted and signed successfully",
      proposal: {
        id: updated.id,
        title: updated.title,
        status: updated.status,
        signatureName: updated.signatureName,
        signedAt: updated.signedAt,
        selectedTierId: updated.selectedTierId,
        selectedAddOnIds: updated.selectedAddOnIds,
      },
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
