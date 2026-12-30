import { Router, type Request } from "express";
import crypto from "crypto";
import { db } from "@workspace/db";
import {
  contentPostsTable,
  creativeVersionsTable,
  creativeFileCommentsTable,
  clientsTable,
  clientCalendarSharesTable,
  tasksTable,
  projectsTable,
  usersTable,
  activityLogsTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { eq, and, or, sql, desc, inArray, isNotNull, isNull, ne, notInArray } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID, isPastDate } from "../lib/validation";
import { requirePermission, requireAnyPermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import {
  ApproveContentPostBody,
  AutoAssignContentMonthBody,
  BatchApproveContentPostsBody,
  BatchUploadContentPostsBody,
  ClientApproveContentPostBody,
  CreateCalendarShareBody,
  CreateContentPostBody,
  CreateContentVersionBody,
  CreateContentVersionCommentBody,
  FinalUploadContentPostBody,
  GenerateContentScriptBody,
  HandoffContentPostBody,
  InternalApproveContentPostBody,
  PinContentCommentBody,
  PublishContentPostBody,
  RejectContentPostBody,
  UpdateCalendarShareBody,
  UpdateContentPostBody,
} from "@workspace/api-zod";
import { assertClientAccess, accessibleClientIds } from "../lib/clientAccess";
import { escapeHtml, findUnsafeLinkField, sendSandboxedHtml } from "../lib/htmlSafety";
import { parseOptInPage, selectListFields, setTotalCount } from "../lib/pagination";
import { NotificationService } from "../services/notificationService";
import {
  autoAssignMonthContentPosts,
  computeThreeDaysPrior,
  pickContentCalendarAssignee,
} from "../services/contentAutoAssignService";
import {
  APPROVABLE_FROM,
  APPROVED_STATUSES,
  CONTENT_PLATFORMS,
  CONTENT_POST_TYPES,
  LIVE_STATUSES,
  assertApprovable,
  assertContentStatusChange,
  assertFinalUpload,
  assertHandoff,
  assertPublishable,
  assertStartStatus,
  isFullyApproved,
  taskStatusForPost,
} from "../lib/contentStages";
import {
  approvalReset,
  assertCreativeMayChange,
  assertOpenedVersion,
  creativeDiffers,
  findPostForUpdate,
  followAssetLink,
  fullApproval,
  isManagerOrAdmin,
  listOf,
  lockPost,
  ownerForStage,
  sendBackChanges,
  stageChanges,
  updatePost,
  versionsWithReplacement,
  withdrawApproval,
} from "../lib/contentMoves";
import { appendComment } from "../lib/contentComments";

export { isManagerOrAdmin };

const router = Router();

/** Approvals and rejections are for managers. */
function assertMayDecide(req: any, what: "approval" | "rejection") {
  if (!isManagerOrAdmin(req.userSystemRole, Boolean(req.userIsDelegatedAdmin), req.userRole)) {
    throw createError(`Forbidden: Content ${what} can only be done by a manager or administrator`, 403);
  }
}

/** 400 unless the given fields are text or left out. */
function assertText(body: any, keys: readonly string[]) {
  for (const key of keys) {
    const value = body?.[key];
    if (value !== undefined && value !== null && typeof value !== "string") throw createError(`${key} must be text`, 400, "VALIDATION_ERROR", key);
  }
}

// How the delivery links are called in a message to the person who typed them.
const DELIVERY_LINK_NAMES: Record<string, string> = {
  fileUrl: "The file link",
  thumbnailUrl: "The thumbnail link",
  sourceFileUrl: "The source file link",
  finalStorageLocation: "The final file",
  publishedUrl: "The link to the live post",
  publicationProofUrl: "The proof link",
};

/** 400 unless the given delivery fields hold a web link or an uploaded file, or are left out. */
function assertDeliveryLinks(body: any, keys: readonly string[]) {
  assertText(body, keys);
  const bad = findUnsafeLinkField(Object.fromEntries(keys.map((key) => [key, body?.[key]?.trim()])), keys);
  if (bad) {
    throw createError(`${DELIVERY_LINK_NAMES[bad]} must be a full web link (https://...) or an uploaded file`, 400, "VALIDATION_ERROR", bad);
  }
}

// Fields that carry links and are rendered as href/src in the UI.
const CONTENT_LINK_FIELDS = [
  "assetsLink",
  "referenceUrl",
  "referenceLinks",
  "mediaUrls",
  "mediaFiles",
  "coverImageUrl",
  "rawFootageUrl",
  "trendingAudioUrl",
] as const;

// Approval/publish stamps and the evidence of a publication are written by their own actions only (final-upload, publish,
// verify-publication). They are never accepted from the body of a create or an edit.
const SERVER_ONLY_CONTENT_FIELDS = [
  "approvedBy",
  "approvedAt",
  "internalApprovedBy",
  "internalApprovedAt",
  "verifiedBy",
  "verifiedAt",
  "verificationStatus",
  "publishedBy",
  "publishedAt",
  "publishingStatus",
  "publishedPlatform",
  "publishedAccount",
  "publishedUrl",
  "platformPostId",
  "publicationProofUrl",
  "finalUploadStatus",
  "finalUploadedBy",
  "finalUploadedAt",
  "finalFileName",
  "finalFileType",
  "finalFileVersion",
  "finalStorageLocation",
  "assetVersions",
  "clientApprovalStatus",
  "clientApprovedBy",
  "clientApprovedAt",
  "version",
  "deletedAt",
  "createdBy",
  "updatedBy",
] as const;

function stripServerOnlyContentFields(body: Record<string, any>) {
  for (const key of SERVER_ONLY_CONTENT_FIELDS) delete body[key];
}

function sanitizeContentPost(body: any, isUpdate = false) {
  stripServerOnlyContentFields(body);
  const badLink = findUnsafeLinkField(body, CONTENT_LINK_FIELDS);
  if (badLink) {
    throw createError(`${badLink} must contain only http(s) links or uploaded files`, 400, undefined, badLink);
  }
  return sanitizeAndValidate(body, {
    uuids: ["clientId"],
    textDates: ["scheduledAt", "shootDate", "taskDueDate"],
    enums: {
      platform: CONTENT_PLATFORMS,
      contentType: CONTENT_POST_TYPES,
      status: ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW", "ADMIN_APPROVED", "SCHEDULED", "PUBLISHED", "SCHEDULING", "POSTED"],
      approvalStatus: ["PENDING", "APPROVED", "REJECTED", "NEEDS_CHANGES"],
      internalApprovalStatus: ["PENDING", "APPROVED", "CHANGES_REQUESTED", "REJECTED"],
    }
  });
}

const CONTENT_COLUMNS = {
  id: contentPostsTable.id,
  platform: contentPostsTable.platform,
  contentType: contentPostsTable.contentType,
  status: contentPostsTable.status,
  caption: contentPostsTable.caption,
  description: contentPostsTable.description,
  referenceUrl: contentPostsTable.referenceUrl,
  assetsLink: contentPostsTable.assetsLink,
  mediaUrls: contentPostsTable.mediaUrls,
  scheduledAt: contentPostsTable.scheduledAt,
  shootDate: contentPostsTable.shootDate,
  taskDueDate: contentPostsTable.taskDueDate,
  clientId: contentPostsTable.clientId,
  clientName: clientsTable.companyName,
  clientStatus: clientsTable.status,
  clientCategory: clientsTable.category,
  title: contentPostsTable.title,
  script: contentPostsTable.script,
  ideation: contentPostsTable.ideation,
  format: contentPostsTable.format,
  needsRevision: contentPostsTable.needsRevision,
  approvalStatus: contentPostsTable.approvalStatus,
  approvedBy: contentPostsTable.approvedBy,
  approvedAt: contentPostsTable.approvedAt,
  rejectionNote: contentPostsTable.rejectionNote,
  referenceLinks: contentPostsTable.referenceLinks,
  customProperties: contentPostsTable.customProperties,
  comments: contentPostsTable.comments,
  assigneeId: contentPostsTable.assigneeId,
  publisherId: contentPostsTable.publisherId,
  linkedTaskId: contentPostsTable.linkedTaskId,
  assetVersions: contentPostsTable.assetVersions,

  // Multi-Role Handoff & Coordination
  ideationAssignedTo: contentPostsTable.ideationAssignedTo,
  videographerId: contentPostsTable.videographerId,
  editorId: contentPostsTable.editorId,
  approverId: contentPostsTable.approverId,
  currentOwnerId: contentPostsTable.currentOwnerId,

  // Ideation, Script & On-Set Reference Pack
  conceptHook: contentPostsTable.conceptHook,
  scriptBody: contentPostsTable.scriptBody,
  scriptScenes: contentPostsTable.scriptScenes,
  trendingAudioUrl: contentPostsTable.trendingAudioUrl,
  shotList: contentPostsTable.shotList,
  shootLocation: contentPostsTable.shootLocation,
  shootTimeSlot: contentPostsTable.shootTimeSlot,
  shootEquipmentProps: contentPostsTable.shootEquipmentProps,

  // Production Handoff & Versioning
  rawFootageUrl: contentPostsTable.rawFootageUrl,
  shootCompletedAt: contentPostsTable.shootCompletedAt,
  videographerNotes: contentPostsTable.videographerNotes,
  mediaFiles: contentPostsTable.mediaFiles,
  coverImageUrl: contentPostsTable.coverImageUrl,
  qcChecklist: contentPostsTable.qcChecklist,
  internalApprovalStatus: contentPostsTable.internalApprovalStatus,
  internalApprovedBy: contentPostsTable.internalApprovedBy,
  internalApprovedAt: contentPostsTable.internalApprovedAt,
  isFastTrack: contentPostsTable.isFastTrack,

  // Delivery lifecycle: client approval, final upload, publishing and verification
  clientApprovalStatus: contentPostsTable.clientApprovalStatus,
  clientApprovedBy: contentPostsTable.clientApprovedBy,
  clientApprovedAt: contentPostsTable.clientApprovedAt,
  finalUploadStatus: contentPostsTable.finalUploadStatus,
  finalFileName: contentPostsTable.finalFileName,
  finalFileType: contentPostsTable.finalFileType,
  finalFileVersion: contentPostsTable.finalFileVersion,
  finalStorageLocation: contentPostsTable.finalStorageLocation,
  finalUploadedBy: contentPostsTable.finalUploadedBy,
  finalUploadedAt: contentPostsTable.finalUploadedAt,
  publishingStatus: contentPostsTable.publishingStatus,
  publishedPlatform: contentPostsTable.publishedPlatform,
  publishedAccount: contentPostsTable.publishedAccount,
  publishedUrl: contentPostsTable.publishedUrl,
  platformPostId: contentPostsTable.platformPostId,
  publicationProofUrl: contentPostsTable.publicationProofUrl,
  publishedBy: contentPostsTable.publishedBy,
  publishedAt: contentPostsTable.publishedAt,
  verificationStatus: contentPostsTable.verificationStatus,
  verifiedBy: contentPostsTable.verifiedBy,
  verifiedAt: contentPostsTable.verifiedAt,
  version: contentPostsTable.version,

  createdAt: contentPostsTable.createdAt,
};

// Statuses after the shoot. Keep equal to PAST_SHOOT_STATUSES in the web app's pages/employee/content.tsx.
const PAST_SHOOT_STATUSES = ["IN_REVIEW", "ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"];

/**
 * `queue=mine`: every post one of the three tabs of the employee content page can show. "My queue" is the caller's own
 * posts (a revision waiting for the caller as editor is among them); the shoot and editing tabs show everybody's.
 */
function inQueueOf(req: Request & { userId?: string }) {
  const userId = req.userId ?? "";
  const p = contentPostsTable;
  return or(
    eq(p.currentOwnerId, userId),
    eq(p.assigneeId, userId),
    eq(p.videographerId, userId),
    eq(p.editorId, userId),
    eq(p.ideationAssignedTo, userId),
    inArray(p.status, ["SHOOTING", "PRODUCTION", "DESIGNING"]),
    and(ne(p.shootDate, ""), notInArray(sql`COALESCE(${p.status}, '')`, PAST_SHOOT_STATUSES)),
  );
}

/** The list columns named in `fields` (always with `id`), so the rest is never read; all of them without it. */
function listColumns(req: Request): typeof CONTENT_COLUMNS {
  const [wanted] = selectListFields(req, [CONTENT_COLUMNS]);
  // Own keys only: a name such as "constructor" is not a column.
  return Object.fromEntries(Object.entries(CONTENT_COLUMNS).filter(([key]) => Object.hasOwn(wanted, key))) as typeof CONTENT_COLUMNS;
}

// ─── GET /api/content ─────────────────────────────────────────
// Optional: limit, offset, page (then X-Total-Count is set), fields=a,b and queue=mine. Without them: every post, every column.
router.get("/", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const { clientId, month, status, currentOwnerId, internalApprovalStatus } = req.query as Record<string, string>;

  // Build WHERE conditions
  const conditions = [];
  if (clientId) conditions.push(eq(contentPostsTable.clientId, clientId));
  if (status) conditions.push(eq(contentPostsTable.status, status));
  if (currentOwnerId) conditions.push(eq(contentPostsTable.currentOwnerId, currentOwnerId));
  if (internalApprovalStatus) conditions.push(eq(contentPostsTable.internalApprovalStatus, internalApprovalStatus));

  // Filter by month (yyyy-MM)
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const { like } = await import("drizzle-orm");
    conditions.push(like(contentPostsTable.scheduledAt, `${month}%`));
  }

  if (req.query.queue !== undefined) {
    if (req.query.queue !== "mine") throw createError("queue can only be: mine", 400, "VALIDATION_ERROR", "queue");
    conditions.push(inQueueOf(req));
  }
  const page = parseOptInPage(req);
  const where = and(isNull(clientsTable.deletedAt), ...conditions);

  const listQuery = db
    .select(listColumns(req))
    .from(contentPostsTable)
    .leftJoin(clientsTable, eq(contentPostsTable.clientId, clientsTable.id))
    .where(where)
    .orderBy(
      sql`CASE WHEN ${contentPostsTable.scheduledAt} IS NULL THEN 1 ELSE 0 END`,
      contentPostsTable.scheduledAt,
      desc(contentPostsTable.createdAt),
      contentPostsTable.id
    )
    .$dynamic();
  if (!page.requested) return res.json(await listQuery);

  const [rows, [counted]] = await Promise.all([
    listQuery.limit(page.limit).offset(page.offset),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(contentPostsTable)
      .leftJoin(clientsTable, eq(contentPostsTable.clientId, clientsTable.id))
      .where(where),
  ]);
  setTotalCount(res, counted.total);
  return res.json(rows);
}));

// ─── GET /api/content/clients ─────────────────────────────────
// One row per client that has posts, in the order in which the clients first appear in the list above.
router.get("/clients", requirePermission("content.view"), asyncHandler(async (_req, res) => {
  const p = contentPostsTable;
  const firstPost = db
    .selectDistinctOn([p.clientId], { clientId: p.clientId, scheduledAt: p.scheduledAt, createdAt: p.createdAt, postId: p.id })
    .from(p)
    .orderBy(p.clientId, p.scheduledAt, desc(p.createdAt), p.id)
    .as("first_post");
  const rows = await db
    .select({
      clientId: clientsTable.id,
      clientName: clientsTable.companyName,
      clientStatus: clientsTable.status,
      clientCategory: clientsTable.category,
    })
    .from(firstPost)
    .innerJoin(clientsTable, eq(clientsTable.id, firstPost.clientId))
    .where(isNull(clientsTable.deletedAt))
    .orderBy(firstPost.scheduledAt, desc(firstPost.createdAt), firstPost.postId);
  return res.json(rows);
}));

// ─── POST /api/content ────────────────────────────────────────
router.post("/", requirePermission("content.create"), validateBody(CreateContentPostBody), asyncHandler(async (req, res) => {
  const requesterSystemRole = (req as any).userSystemRole;
  const requesterRole = (req as any).userRole;
  const isDelegatedAdmin = Boolean((req as any).userIsDelegatedAdmin);
  const isManager = isManagerOrAdmin(requesterSystemRole, isDelegatedAdmin, requesterRole);

  if (!isManager) {
    throw createError("Forbidden: Only managers and administrators can create content posts", 403);
  }

  const { id: _id, createdAt: _ts, ...body } = req.body ?? {};
  const sanitized = sanitizeContentPost(body, false);
  assertStartStatus(sanitized.status);
  for (const key of ["approvalStatus", "internalApprovalStatus"] as const) {
    if (sanitized[key] && sanitized[key] !== "PENDING") {
      throw createError("A new post has no approvals yet; use the approval actions once it is in review", 409, "INVALID_STATE", key);
    }
  }

  if (sanitized.scheduledAt && isPastDate(sanitized.scheduledAt)) {
    throw createError("Post Date cannot be earlier than today's date. Please select today or a future date.", 400);
  }
  if (sanitized.shootDate && isPastDate(sanitized.shootDate)) {
    throw createError("Shoot Date cannot be earlier than today's date. Please select today or a future date.", 400);
  }

  // Preserve initial version in assetVersions if assetsLink or mediaFiles present
  if (sanitized.assetsLink || (Array.isArray(sanitized.mediaFiles) && sanitized.mediaFiles.length > 0)) {
    sanitized.assetVersions = [
      {
        version: 1,
        url: sanitized.assetsLink || sanitized.mediaFiles?.[0] || "",
        mediaFiles: sanitized.mediaFiles || [],
        uploadedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        uploadedBy: (req as any).userId || "system",
        uploadedByName: (req as any).userName || "Team Member",
        note: "Initial version upload",
      },
    ];
  }

  // Auto-set 3-day-prior task due date & role-based assignee when omitted
  if (sanitized.scheduledAt && !sanitized.taskDueDate) {
    sanitized.taskDueDate = computeThreeDaysPrior(sanitized.scheduledAt);
  }
  if (!sanitized.assigneeId || sanitized.assigneeId === "UNASSIGNED") {
    const autoAssigned = await pickContentCalendarAssignee({
      contentType: sanitized.contentType,
      title: sanitized.title,
      scheduledAt: sanitized.scheduledAt,
      taskDueDate: sanitized.taskDueDate,
    });
    if (autoAssigned) {
      sanitized.assigneeId = autoAssigned;
    }
  }

  // Determine current active stage owner
  if (!sanitized.currentOwnerId) {
    sanitized.currentOwnerId = ownerForStage(sanitized.status, sanitized);
  }

  // If assigneeId or role assignee is provided and no linkedTaskId exists, auto-create SOP task in Task Board
  let notifyUserId: string | null = null;
  const effectiveAssignee = sanitized.assigneeId || sanitized.editorId || sanitized.videographerId || sanitized.ideationAssignedTo || sanitized.currentOwnerId;
  const row = await db.transaction(async (tx) => {
    if (effectiveAssignee && effectiveAssignee !== "UNASSIGNED" && !sanitized.linkedTaskId) {
      const [clientProject] = sanitized.clientId
        ? await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.clientId, sanitized.clientId)).limit(1)
        : [];
      const [clientRow] = sanitized.clientId
        ? await tx.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, sanitized.clientId)).limit(1)
        : [];
      const linkedTaskTitle = clientRow?.companyName
        ? `[Content - ${clientRow.companyName}] ${sanitized.title || "Social Media Post"}`
        : `[Content] ${sanitized.title || "Social Media Post"}`;

      const [task] = await tx.insert(tasksTable).values({
        title: linkedTaskTitle,
        projectId: clientProject?.id || null,
        assigneeId: effectiveAssignee,
        dueDate: (sanitized.taskDueDate || sanitized.shootDate || sanitized.scheduledAt)
          ? new Date(sanitized.taskDueDate || sanitized.shootDate || sanitized.scheduledAt)
          : new Date(Date.now() + 5 * 86400000),
        status: taskStatusForPost(sanitized.status) ?? "TODO",
        priority: "MEDIUM",
        approvalStatus: "APPROVED",
        description: `Auto-linked from Content Studio: ${sanitized.format || sanitized.contentType || "Post"} for ${sanitized.platform || "Social"}.\n\nCaption/Hook: ${sanitized.conceptHook || sanitized.caption || "None"}`,
        createdBy: (req as any).userId,
      }).returning();

      sanitized.linkedTaskId = task.id;
      if (effectiveAssignee !== (req as any).userId) notifyUserId = effectiveAssignee;
    }
    const [created] = await tx.insert(contentPostsTable).values(sanitized).returning();
    return created;
  });
  if (notifyUserId) {
    NotificationService.createNotification({
      userId: notifyUserId,
      title: `📝 New Content Task Assigned: ${row.title || "Social Media Post"}`,
      message: `You were assigned to "${row.title || "Content Post"}" on the Content Calendar.`,
      type: "TASK",
      priority: "MEDIUM",
      actionUrl: `/content?postId=${row.id}`,
      referenceId: row.id,
      referenceType: "CONTENT",
      senderId: (req as any).userId,
    }).catch(() => {});
  }
  return res.status(201).json(row);
}));

// ─── POST /api/content/batch-upload (Fast-Track Upload) ───────
router.post("/batch-upload", requirePermission("content.create"), validateBody(BatchUploadContentPostsBody), asyncHandler(async (req, res) => {
  const { posts } = req.body || {};
  if (!Array.isArray(posts) || posts.length === 0) {
    throw createError("An array of posts is required for batch upload", 400);
  }

  const userId = (req as any).userId || "system";
  const createdList = [];

  const batchIsManager = isManagerOrAdmin(
    (req as any).userSystemRole,
    Boolean((req as any).userIsDelegatedAdmin),
    (req as any).userRole,
  );
  if (posts.length > 100) throw createError("A batch upload may contain at most 100 posts", 400);

  for (const item of posts) {
    if (!item || typeof item !== "object") throw createError("Each post must be an object", 400);
    const badLink = findUnsafeLinkField(item, CONTENT_LINK_FIELDS);
    if (badLink) throw createError(`${badLink} must contain only http(s) links or uploaded files`, 400, undefined, badLink);
    if (item.clientId !== undefined && item.clientId !== null && item.clientId !== "" && !isValidUUID(String(item.clientId))) {
      throw createError("Invalid clientId format", 400, undefined, "clientId");
    }
    // Managers may upload for any client; everyone else only for clients they are assigned to.
    if (!batchIsManager) {
      if (!item.clientId) throw createError("clientId is required for batch upload", 400, undefined, "clientId");
      await assertClientAccess(req, String(item.clientId));
    }
    const postRecord: any = {
      title: item.title || "Ready Upload Post",
      clientId: item.clientId || null,
      platform: item.platform || "INSTAGRAM",
      contentType: item.contentType || (["CAROUSEL", "POST", "STORY"].includes(item.format) ? item.format : "REEL"),
      format: item.format || "REEL",
      caption: item.caption || "",
      scheduledAt: item.scheduledAt || null,
      assetsLink: item.assetsLink || (Array.isArray(item.mediaFiles) ? item.mediaFiles[0] : null),
      mediaFiles: Array.isArray(item.mediaFiles) ? item.mediaFiles : (item.assetsLink ? [item.assetsLink] : []),
      coverImageUrl: item.coverImageUrl || null,
      status: "IN_REVIEW",
      internalApprovalStatus: "PENDING",
      isFastTrack: "true",
      assetVersions: [
        {
          version: 1,
          url: item.assetsLink || (Array.isArray(item.mediaFiles) ? item.mediaFiles[0] : ""),
          mediaFiles: Array.isArray(item.mediaFiles) ? item.mediaFiles : [],
          uploadedBy: userId,
          uploadedByName: (req as any).userName || "Editor",
          note: "Fast-track ready upload",
          createdAt: new Date().toISOString(),
        }
      ],
    };

    const [created] = await db.insert(contentPostsTable).values(postRecord).returning();
    createdList.push(created);
  }

  // Notify Managers
  await NotificationService.notifyAdminsAndManagers({
    type: "CONTENT_IN_REVIEW",
    title: `⚡ ${createdList.length} Fast-Track Post(s) Uploaded to Approval Queue`,
    message: `Ready for one-click PC review and scheduling.`,
    actionUrl: "/content",
  }).catch(() => {});

  return res.status(201).json({ success: true, count: createdList.length, posts: createdList });
}));

// ─── POST /api/content/batch-approve ─────────────────────────
router.post("/batch-approve", requirePermission("content.edit"), validateBody(BatchApproveContentPostsBody), asyncHandler(async (req, res) => {
  const requesterSystemRole = (req as any).userSystemRole;
  const requesterRole = (req as any).userRole;
  const isDelegatedAdmin = Boolean((req as any).userIsDelegatedAdmin);

  if (!isManagerOrAdmin(requesterSystemRole, isDelegatedAdmin, requesterRole)) {
    throw createError("Forbidden: Content approval can only be done by a manager or administrator", 403);
  }

  // `versions` (optional): the version of each post as the approver saw it, by id.
  const { ids, versions } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) {
    throw createError("IDs array is required", 400);
  }
  if (ids.length > 200 || ids.some((id: unknown) => typeof id !== "string" || !isValidUUID(id))) {
    throw createError("ids must be up to 200 valid content IDs", 400, "VALIDATION_ERROR", "ids");
  }
  if (
    versions !== undefined &&
    (!versions || typeof versions !== "object" || Array.isArray(versions) || Object.values(versions).some((v) => !Number.isInteger(v)))
  ) {
    throw createError("versions must give the version number of each post you opened, by post id", 400, "VALIDATION_ERROR", "versions");
  }

  const userId = (req as any).userId ?? null;
  // Stage gate: only posts that are IN_REVIEW, and still as the approver saw them, are approved; everything else is
  // reported back as skipped.
  const changed: string[] = [];
  const updatedRows = await db.transaction(async (tx) => {
    const rows = [];
    // One order for everybody, so two overlapping batches cannot block each other.
    for (const id of Array.from(new Set(ids as string[])).sort()) {
      const post = await findPostForUpdate(tx, id);
      if (!post || !APPROVABLE_FROM.includes(post.status ?? "")) continue;
      if (versions?.[id] !== undefined && versions[id] !== post.version) {
        changed.push(id);
        continue;
      }
      rows.push(await updatePost(tx, post, fullApproval(userId), userId));
    }
    return rows;
  });

  const approvedIds = new Set(updatedRows.map((r) => r.id));
  const skipped = (ids as string[]).filter((id) => !approvedIds.has(id));
  if (updatedRows.length === 0 && changed.length > 0) {
    throw createError(
      "Nothing was approved: the selected posts changed after you opened them. Check the latest versions, then approve again.",
      409,
      "VERSION_CONFLICT",
      "versions",
      { skipped, changed },
    );
  }
  if (updatedRows.length === 0) {
    throw createError(
      "None of the selected posts are in review, so none were approved",
      409,
      "INVALID_TRANSITION",
      "status",
      { skipped, allowedFrom: [...APPROVABLE_FROM] },
    );
  }
  return res.json({ success: true, count: updatedRows.length, posts: updatedRows, skipped, changed });
}));

// ─── POST /api/content/:id/handoff (Role & Stage Transitions) ─
router.post("/:id/handoff", requirePermission("content.edit"), validateBody(HandoffContentPostBody), asyncHandler(async (req, res) => {
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);
  const { action, payload } = req.body || {};
  if (!["TO_SHOOTING", "TO_PRODUCTION", "TO_IN_REVIEW", "ROUTE_REVISION"].includes(action)) {
    throw createError("Unsupported handoff action", 400, undefined, "action");
  }
  const badHandoffLink = findUnsafeLinkField(payload, CONTENT_LINK_FIELDS);
  if (badHandoffLink) {
    throw createError(`${badHandoffLink} must contain only http(s) links or uploaded files`, 400, undefined, badHandoffLink);
  }

  const currentUserId = (req as any).userId;
  // People are told once the change is stored.
  const notify: Array<() => Promise<unknown>> = [];
  const updated = await db.transaction(async (tx) => {
    const post = await lockPost(tx, contentId);
    const updates: any = {};

    // Ownership: a handoff may only be performed by a manager or by someone on this post's pipeline.
    const handoffIsManager = isManagerOrAdmin(
      (req as any).userSystemRole,
      Boolean((req as any).userIsDelegatedAdmin),
      (req as any).userRole,
    );
    const onPipeline = [
      post.currentOwnerId,
      post.assigneeId,
      post.ideationAssignedTo,
      post.videographerId,
      post.editorId,
      post.approverId,
    ].includes(currentUserId);
    if (!handoffIsManager && !onPipeline) {
      throw createError("Forbidden: You are not part of this post's production pipeline", 403);
    }
    assertHandoff(action, post.status);

    if (action === "TO_SHOOTING") {
      // Stage 1 -> Stage 2: Send brief & references to Videographer
      updates.status = "SHOOTING";
      if (payload?.videographerId) updates.videographerId = payload.videographerId;
      if (payload?.shootDate) updates.shootDate = payload.shootDate;
      if (payload?.shootTimeSlot) updates.shootTimeSlot = payload.shootTimeSlot;
      if (payload?.shootLocation) updates.shootLocation = payload.shootLocation;
      if (payload?.shotList) updates.shotList = payload.shotList;
      if (payload?.shootEquipmentProps) updates.shootEquipmentProps = payload.shootEquipmentProps;
      if (payload?.conceptHook) updates.conceptHook = payload.conceptHook;
      if (payload?.scriptBody) updates.scriptBody = payload.scriptBody;
      if (payload?.scriptScenes) updates.scriptScenes = payload.scriptScenes;
      if (payload?.referenceLinks) updates.referenceLinks = payload.referenceLinks;
      if (payload?.trendingAudioUrl) updates.trendingAudioUrl = payload.trendingAudioUrl;

      const targetVideographer = payload?.videographerId || post.videographerId;
      updates.currentOwnerId = targetVideographer || null;

      if (targetVideographer) {
        notify.push(() => NotificationService.createNotification({
          userId: targetVideographer,
          type: "TASK_ASSIGNED",
          title: `🎥 New Shoot Brief: ${post.title || "Content Post"}`,
          message: `Brief, script, and shot list ready for shoot on ${payload?.shootDate || post.shootDate || "scheduled date"}.`,
          actionUrl: "/employee/content",
        }));
      }
    } else if (action === "TO_PRODUCTION") {
      // Stage 2 -> Stage 3: Videographer hands off raw footage to Editor
      updates.status = "PRODUCTION";
      updates.shootCompletedAt = new Date();
      if (payload?.rawFootageUrl) updates.rawFootageUrl = payload.rawFootageUrl;
      if (payload?.videographerNotes) updates.videographerNotes = payload.videographerNotes;
      if (payload?.editorId) updates.editorId = payload.editorId;

      const targetEditor = payload?.editorId || post.editorId;
      updates.currentOwnerId = targetEditor || null;

      if (targetEditor) {
        notify.push(() => NotificationService.createNotification({
          userId: targetEditor,
          type: "TASK_ASSIGNED",
          title: `🎬 Raw Footage Ready for Editing: ${post.title || "Content Post"}`,
          message: `Videographer uploaded raw footage. Best takes and notes attached.`,
          actionUrl: "/employee/content",
        }));
      }
    } else if (action === "TO_IN_REVIEW") {
      // Stage 3 -> Stage 4: Editor sends finished deliverable for internal approval
      updates.status = "IN_REVIEW";
      // A resubmission is a fresh review: earlier decisions no longer apply to what is being sent now.
      Object.assign(updates, approvalReset(post), { needsRevision: "false" });
      if (post.finalUploadStatus === "UPLOADED") updates.finalUploadStatus = "PENDING";
      updates.currentOwnerId = payload?.approverId || post.approverId || null;

      if (payload?.assetsLink || payload?.mediaFiles) {
        if (payload.assetsLink) updates.assetsLink = payload.assetsLink;
        updates.mediaFiles = payload.mediaFiles || [payload.assetsLink];
        updates.mediaUrls = updates.mediaFiles;
        if (payload.coverImageUrl) updates.coverImageUrl = payload.coverImageUrl;

        const existingVersions = Array.isArray(post.assetVersions) ? [...(post.assetVersions as any[])] : [];
        const newVersionNum = existingVersions.length + 1;
        existingVersions.push({
          version: newVersionNum,
          url: payload.assetsLink || (payload.mediaFiles?.[0] || ""),
          mediaFiles: payload.mediaFiles || [],
          uploadedBy: currentUserId || "system",
          uploadedByName: (req as any).userName || "Editor",
          note: payload.note || `Version ${newVersionNum} uploaded`,
          createdAt: new Date().toISOString(),
        });
        updates.assetVersions = existingVersions;
      }

      if (payload?.qcChecklist) {
        updates.qcChecklist = payload.qcChecklist;
      }

      // Notify Approver / Admins
      notify.push(() => NotificationService.notifyAdminsAndManagers({
        type: "CONTENT_IN_REVIEW",
        title: `👀 Edit Ready for Approval: ${post.title || "Content Post"}`,
        message: `Editor has submitted a new version for PC review and proofing.`,
        actionUrl: "/content",
      }));
    } else if (action === "ROUTE_REVISION") {
      // Revision routing: send back to Editor, Videographer, or Strategist
      const { targetRole, revisionNote, timestampSec, frameCoordX, frameCoordY } = payload || {};
      updates.needsRevision = "true";

      if (targetRole === "VIDEOGRAPHER") {
        updates.status = "SHOOTING";
      } else if (targetRole === "STRATEGIST") {
        updates.status = "SCRIPTING";
      } else {
        // Default to Editor
        updates.status = "PRODUCTION";
      }
      updates.currentOwnerId = ownerForStage(updates.status, post) ?? null;
      // An approval given before no longer holds.
      Object.assign(updates, stageChanges(post, updates.status), { internalApprovalStatus: "CHANGES_REQUESTED" });

      // Add revision note as a timestamped comment
      if (revisionNote) {
        const existingComments = Array.isArray(post.comments) ? [...(post.comments as any[])] : [];
        existingComments.push({
          id: crypto.randomUUID(),
          userId: currentUserId,
          comment: `[Revision Request] ${revisionNote}`,
          timestampSec: timestampSec !== undefined ? Number(timestampSec) : null,
          frameCoordX: frameCoordX !== undefined ? Number(frameCoordX) : null,
          frameCoordY: frameCoordY !== undefined ? Number(frameCoordY) : null,
          createdAt: new Date().toISOString(),
        });
        updates.comments = existingComments;
      }

      if (updates.currentOwnerId) {
        notify.push(() => NotificationService.createNotification({
          userId: updates.currentOwnerId,
          type: "TASK_ASSIGNED",
          title: `⚠️ Revision Requested: ${post.title || "Content Post"}`,
          message: revisionNote ? `Feedback: ${revisionNote}` : `Please review feedback and update the asset.`,
          actionUrl: "/employee/content",
        }));
      }
    }

    const remark = action === "ROUTE_REVISION" && payload?.revisionNote ? { rejectionReason: String(payload.revisionNote) } : {};
    const assignee = updates.currentOwnerId || post.assigneeId;
    return updatePost(tx, post, updates, currentUserId, { ...(assignee ? { assigneeId: assignee } : {}), ...remark });
  });
  for (const send of notify) await send().catch(() => {});

  return res.json({ success: true, post: updated });
}));

// ─── POST /api/content/ai-script-generate  (alias: /script-template) ─────────────
// HONEST NAME: this endpoint does NOT call an AI model. It fills a fixed script / scene / shot-list TEMPLATE with the
// topic and brand name. The response says so (`generated: false`, `source: "template"`) so no caller or UI can mistake
// it for model output. The route keeps its old path for the web app; `/script-template` is the accurate alias.
const MAX_TEMPLATE_FIELD = 200;
function templateField(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") throw createError("topic and clientName must be text", 400);
  const trimmed = value.trim();
  if (trimmed.length > MAX_TEMPLATE_FIELD) throw createError(`Text is too long (max ${MAX_TEMPLATE_FIELD} characters)`, 400);
  return trimmed || fallback;
}

router.post(["/ai-script-generate", "/script-template"], requirePermission("content.view"), validateBody(GenerateContentScriptBody), asyncHandler(async (req, res) => {
  const { topic, clientName } = req.body || {};

  const cleanTopic = templateField(topic, "[your topic]");
  const brand = templateField(clientName, "[your brand]");

  // A fill-in-the-blank skeleton. It states no facts about the brand: no statistics, results, offers or
  // promises. Everything the team must supply is in [square brackets].
  const sceneId = () => crypto.randomUUID();
  const shot = (shotNumber: number, framing: string, cameraMovement: string, description: string, lightingAudioNote: string) => ({
    id: crypto.randomUUID(),
    shotNumber,
    framing,
    cameraMovement,
    description,
    lightingAudioNote,
    isCaptured: false,
    bestTakeNote: "",
  });

  const generated = {
    conceptHook: `[Hook: one sentence that gets attention about ${cleanTopic}]`,
    scriptBody: [
      `TEMPLATE DRAFT (not AI-written, fill in the [brackets])`,
      ``,
      `Hook: [One sentence that makes the viewer stop scrolling, about ${cleanTopic}.]`,
      ``,
      `Point 1: [The problem or question the viewer has about ${cleanTopic}.]`,
      ``,
      `Point 2: [What ${brand} does or suggests. Use only facts you can show.]`,
      ``,
      `Call to action: [What the viewer should do next.]`,
    ].join("\n"),
    scriptScenes: [
      {
        id: sceneId(),
        sceneNo: 1,
        timecode: "[time range]",
        visualDirection: "[Opening shot for the hook]",
        spokenAudio: `[Hook line about ${cleanTopic}]`,
        onScreenText: "[On-screen text]",
      },
      {
        id: sceneId(),
        sceneNo: 2,
        timecode: "[time range]",
        visualDirection: "[Visual for point 1]",
        spokenAudio: "[Line for point 1]",
        onScreenText: "[On-screen text]",
      },
      {
        id: sceneId(),
        sceneNo: 3,
        timecode: "[time range]",
        visualDirection: `[Visual for point 2, showing ${brand}]`,
        spokenAudio: "[Line for point 2]",
        onScreenText: "[On-screen text]",
      },
      {
        id: sceneId(),
        sceneNo: 4,
        timecode: "[time range]",
        visualDirection: "[Closing shot]",
        spokenAudio: "[Call to action line]",
        onScreenText: "[On-screen text]",
      },
    ],
    shotList: [
      shot(1, "CLOSE_UP", "STATIC", "[Opening / hook shot]", "[Lighting and audio notes]"),
      shot(2, "MEDIUM", "STATIC", "[Shot for point 1]", "[Lighting and audio notes]"),
      shot(3, "B_ROLL", "STATIC", "[B-roll for point 2]", "[Lighting and audio notes]"),
      shot(4, "CLOSE_UP", "STATIC", "[Closing / call to action shot]", "[Lighting and audio notes]"),
    ],
  };

  return res.json({
    success: true,
    generated: false,
    source: "template",
    isTemplate: true,
    label: "TEMPLATE DRAFT",
    note: "Template draft: your topic and brand name are filled in, everything else is a [bracketed] placeholder. No AI model was called and no claims or numbers are included.",
    ...generated,
  });
}));

// ─── GET /api/content/shoot-sheet-pdf ─────────────────────────
router.get("/shoot-sheet-pdf", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const { date, clientId } = req.query as { date?: string; clientId?: string };
  if (!date) throw createError("Query parameter 'date' (YYYY-MM-DD) is required", 400);
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw createError("Query parameter 'date' must be YYYY-MM-DD", 400, undefined, "date");
  }
  if (clientId !== undefined) {
    if (typeof clientId !== "string") throw createError("Invalid clientId format", 400);
    await assertClientAccess(req, clientId);
  }
  const esc = escapeHtml;

  const conditions = [eq(contentPostsTable.shootDate, date)];
  if (clientId) conditions.push(eq(contentPostsTable.clientId, clientId));

  const posts = await db
    .select(CONTENT_COLUMNS)
    .from(contentPostsTable)
    .leftJoin(clientsTable, eq(contentPostsTable.clientId, clientsTable.id))
    .where(and(isNull(clientsTable.deletedAt), ...conditions));

  const clientName = posts[0]?.clientName || "Agency OS Client";

  const postsHtml = posts.map((p, idx) => {
    const scenes = Array.isArray(p.scriptScenes) ? p.scriptScenes : [];
    const shots = Array.isArray(p.shotList) ? p.shotList : [];
    const refs = Array.isArray(p.referenceLinks) ? p.referenceLinks : [];

    const scenesRows = scenes.map((s: any) => `
      <tr>
        <td style="padding:6px 10px;border:1px solid #e2e8f0;font-weight:700;text-align:center">${esc(s.sceneNo || 1)}</td>
        <td style="padding:6px 10px;border:1px solid #e2e8f0;font-family:monospace;font-size:11px">${esc(s.timecode || "0:00")}</td>
        <td style="padding:6px 10px;border:1px solid #e2e8f0">${esc(s.visualDirection || "—")}</td>
        <td style="padding:6px 10px;border:1px solid #e2e8f0">${esc(s.spokenAudio || "—")}</td>
        <td style="padding:6px 10px;border:1px solid #e2e8f0;font-weight:600;color:#6366f1">${esc(s.onScreenText || "—")}</td>
      </tr>
    `).join("");

    const shotsRows = shots.map((sh: any) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:11.5px">
        <div>
          <span style="font-weight:700;margin-right:8px">[ ] Shot ${esc(sh.shotNumber)}:</span>
          <span style="display:inline-block;padding:1px 6px;border-radius:4px;background:#f3f4f6;font-size:10px;font-weight:600;margin-right:6px">${esc(sh.framing)}</span>
          <span style="display:inline-block;padding:1px 6px;border-radius:4px;background:#eef2ff;color:#4f46e5;font-size:10px;font-weight:600;margin-right:8px">${esc(sh.cameraMovement)}</span>
          <span>${esc(sh.description)}</span>
        </div>
        <div style="font-family:monospace;color:#64748b;font-size:11px">Best Take: ________</div>
      </div>
    `).join("");

    return `
      <div style="border:1px solid #cbd5e1;border-radius:8px;padding:16px;margin-bottom:24px;page-break-inside:avoid;background:#ffffff">
        <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #6366f1;padding-bottom:8px;margin-bottom:12px">
          <div>
            <span style="background:#6366f1;color:#ffffff;font-size:11px;font-weight:800;padding:2px 8px;border-radius:4px;margin-right:8px">POST #${idx+1}</span>
            <strong style="font-size:15px;color:#0f172a">${esc(p.title || "Social Post")}</strong>
            <span style="color:#64748b;font-size:12px;margin-left:8px">(${esc(p.format || p.contentType || "Reel")})</span>
          </div>
          <div style="font-size:11px;color:#64748b">Location: <strong>${esc(p.shootLocation || "Studio")}</strong> | Time: <strong>${esc(p.shootTimeSlot || "Morning")}</strong></div>
        </div>

        ${p.conceptHook ? `
          <div style="background:#f8fafc;border-left:4px solid #f59e0b;padding:8px 12px;margin-bottom:12px;font-size:12px">
            <strong style="color:#d97706">Visual & Verbal Hook:</strong> ${esc(p.conceptHook)}
          </div>
        ` : ""}

        ${scenes.length > 0 ? `
          <div style="margin-bottom:12px">
            <div style="font-size:11px;font-weight:800;text-transform:uppercase;color:#475569;margin-bottom:6px">Scene-by-Scene Script Breakdown:</div>
            <table style="width:100%;border-collapse:collapse;font-size:11.5px">
              <thead>
                <tr style="background:#f1f5f9;color:#334155;text-align:left">
                  <th style="padding:6px 10px;border:1px solid #e2e8f0;width:30px">#</th>
                  <th style="padding:6px 10px;border:1px solid #e2e8f0;width:70px">Time</th>
                  <th style="padding:6px 10px;border:1px solid #e2e8f0">Visual Direction</th>
                  <th style="padding:6px 10px;border:1px solid #e2e8f0">Spoken Audio</th>
                  <th style="padding:6px 10px;border:1px solid #e2e8f0">On-Screen Text</th>
                </tr>
              </thead>
              <tbody>${scenesRows}</tbody>
            </table>
          </div>
        ` : ""}

        ${shots.length > 0 ? `
          <div>
            <div style="font-size:11px;font-weight:800;text-transform:uppercase;color:#475569;margin-bottom:6px">On-Set Shot Checklist:</div>
            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">${shotsRows}</div>
          </div>
        ` : ""}
      </div>
    `;
  }).join("");

  const fullHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <title>Shoot Call Sheet — ${esc(date)}</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1e293b; margin: 24px; }
        @media print { body { margin: 12px; } }
      </style>
    </head>
    <body>
      <div style="display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #0f172a;padding-bottom:12px;margin-bottom:20px">
        <div>
          <h1 style="margin:0;font-size:24px;font-weight:900;letter-spacing:-0.5px">SHOOT DAY CALL SHEET</h1>
          <p style="margin:4px 0 0 0;color:#64748b;font-size:13px">Client: <strong>${esc(clientName)}</strong> | Scheduled Date: <strong>${esc(date)}</strong></p>
        </div>
        <div style="text-align:right">
          <div style="font-size:20px;font-weight:800;color:#6366f1">${posts.length} Posts to Shoot</div>
          <div style="font-size:11px;color:#94a3b8">Agency OS Production Studio</div>
        </div>
      </div>

      ${postsHtml || "<p>No posts scheduled for this shoot date.</p>"}

      <div style="margin-top:30px;padding-top:14px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;font-size:11px;color:#64748b">
        <div>Videographer Sign-Off: ____________________</div>
        <div>Total Raw Footage Links / Hard Drives Collected: [  ]</div>
        <div>Date Completed: ____________________</div>
      </div>
    </body>
    </html>
  `;

  return sendSandboxedHtml(res, fullHtml);
}));

// ─── PATCH /api/content/:id ───────────────────────────────────
router.patch("/:id", requirePermission("content.edit"), validateBody(UpdateContentPostBody), asyncHandler(async (req, res) => {
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);
  // Comments are added and removed one at a time (see /comments routes); a saved form never replaces the list.
  const { id: _id, createdAt: _ts, comments: _comments, version: openedVersion, ...body } = req.body ?? {};

  // People are told once the change is stored.
  const notify: Array<() => Promise<unknown>> = [];
  const saved = await db.transaction(async (tx) => {
    const existing = await lockPost(tx, contentId);
    // The form sends the version it was opened with, so it never writes over a change it has not seen.
    assertOpenedVersion(existing, openedVersion);
    // A value that is not changing is not re-validated (older rows hold types such as STATIC_POST or COMPLETED).
    for (const key of ["contentType", "platform", "status"] as const) {
      if (body[key] === existing[key]) delete body[key];
    }
    const sanitized = sanitizeContentPost(body, true);
    if (sanitized.status === null) delete sanitized.status;

    const requesterSystemRole = (req as any).userSystemRole;
    const requesterRole = (req as any).userRole;
    const isDelegatedAdmin = Boolean((req as any).userIsDelegatedAdmin);
    const isManager = isManagerOrAdmin(requesterSystemRole, isDelegatedAdmin, requesterRole);

    if (!isManager) {
      if (
        sanitized.internalApprovalStatus === "APPROVED" ||
        sanitized.approvalStatus === "APPROVED" ||
        sanitized.status === "ADMIN_APPROVED"
      ) {
        throw createError("Forbidden: Content approval can only be done by a manager or administrator", 403);
      }
    }

    // Approval-stamp and ownership fields are not editable by non-managers (set by the workflow endpoints).
    if (!isManager) {
      for (const key of ["publisherId", "approvalStatus", "internalApprovalStatus", "approverId", "linkedTaskId", "isFastTrack", "rejectionNote"]) {
        delete (sanitized as any)[key];
      }
    }

    // Strict rule: Other than a manager or administrator, no one can assign or unassign team members or edit post specs
    if (!isManager) {
      const disallowedFields = [
        "clientId",
        "title",
        "caption",
        "platform",
        "contentType",
        "format",
        "priority",
        "scheduledAt",
        "shootDate",
        "status",
        "assigneeId",
        "editorId",
        "videographerId",
        "ideationAssignedTo",
        "approverId",
      ];
      for (const f of disallowedFields) {
        if ((sanitized as any)[f] !== undefined && (sanitized as any)[f] !== (existing as any)[f]) {
          // Allow assigned publisher to mark post as PUBLISHED / POSTED
          if (
            f === "status" &&
            existing.publisherId &&
            existing.publisherId === (req as any).userId &&
            ["PUBLISHED", "POSTED"].includes(String(sanitized.status || ""))
          ) {
            continue;
          }
          throw createError("Forbidden: Only managers and administrators can edit post specifications and assignments", 403);
        }
      }
    }

    // Approvals are given by the approval actions, which stamp who decided. An edit may only put a decision back to
    // PENDING while the post is still being worked on.
    for (const key of ["approvalStatus", "internalApprovalStatus"] as const) {
      if (sanitized[key] === undefined) continue;
      if (sanitized[key] === null || sanitized[key] === (existing[key] ?? "PENDING")) {
        delete sanitized[key];
      } else if (sanitized[key] !== "PENDING" || [...APPROVED_STATUSES, ...LIVE_STATUSES].includes(existing.status ?? "")) {
        throw createError("Approvals are changed with the approval actions, not by editing the post", 409, "INVALID_STATE", key);
      }
    }

    // Stage gate: a status change must be an allowed move (never straight to ADMIN_APPROVED, SCHEDULED and PUBLISHED only
    // when approved, nothing out of a published/posted post). Edits that keep the status are unaffected.
    if (typeof sanitized.status === "string" && sanitized.status !== (existing.status ?? "IDEA")) {
      assertContentStatusChange(existing.status, sanitized.status, existing, { scheduledAt: sanitized.scheduledAt });
      const { needsRevision: flag } = sanitized;
      Object.assign(sanitized, stageChanges(existing, sanitized.status), flag !== undefined ? { needsRevision: flag } : {});
    }

    if (
      sanitized.scheduledAt !== undefined &&
      sanitized.scheduledAt !== existing.scheduledAt &&
      isPastDate(sanitized.scheduledAt)
    ) {
      throw createError("Post Date cannot be earlier than today's date. Please select today or a future date.", 400);
    }

    if (
      sanitized.shootDate !== undefined &&
      sanitized.shootDate !== existing.shootDate &&
      isPastDate(sanitized.shootDate)
    ) {
      throw createError("Shoot Date cannot be earlier than today's date. Please select today or a future date.", 400);
    }

    // The media lists the calendar and the client view read must follow a replaced or cleared asset link.
    if (sanitized.assetsLink !== undefined && (sanitized.assetsLink || null) !== (existing.assetsLink || null)) {
      Object.assign(sanitized, followAssetLink(existing, sanitized.assetsLink || null, sanitized));
    }
    const creativeChanged = creativeDiffers(existing, sanitized);
    const captionRewritten =
      sanitized.caption !== undefined && Boolean(existing.caption) && sanitized.caption !== existing.caption;
    if (creativeChanged) assertCreativeMayChange(existing);
    // An approval was given by one client, so it does not go along to another.
    const clientChanged = sanitized.clientId !== undefined && (sanitized.clientId || null) !== (existing.clientId || null);
    if (clientChanged && LIVE_STATUSES.includes(existing.status ?? "")) {
      throw createError("This post is already published, so it cannot be moved to another client", 409, "INVALID_STATE", "clientId");
    }

    // Recompute 3-day-prior task deadline automatically when post date changes (unless explicitly set)
    if (
      sanitized.scheduledAt &&
      sanitized.scheduledAt !== existing.scheduledAt &&
      sanitized.taskDueDate === undefined
    ) {
      sanitized.taskDueDate = computeThreeDaysPrior(sanitized.scheduledAt);
    }

    // Removing the date unschedules the post. It counts as approved only if both approvals were really given; an old post
    // that was scheduled without them goes to review.
    if (sanitized.scheduledAt === null && ["SCHEDULED", "SCHEDULING"].includes(sanitized.status ?? existing.status ?? "")) {
      if (isFullyApproved(existing)) sanitized.status = "ADMIN_APPROVED";
      else Object.assign(sanitized, stageChanges(existing, "IN_REVIEW"), { status: "IN_REVIEW" });
    }

    // What was approved has changed: withdraw the approval and send the post back to review.
    if (creativeChanged || captionRewritten || clientChanged) {
      if (LIVE_STATUSES.includes(sanitized.status ?? "")) {
        throw createError(
          clientChanged
            ? "Move the post to the other client and have it approved first; it cannot be moved and published in one step"
            : "Save the new creative or caption for review first; a post cannot be changed and published in one step",
          409,
          "INVALID_STATE",
          "status",
        );
      }
      const withdrawn = await withdrawApproval(
        tx,
        existing,
        clientChanged ? "The post was moved to another client after approval" : "The creative was changed after approval",
      );
      // A move back into production in the same save stands; anything else goes to review.
      if (sanitized.status && !APPROVED_STATUSES.includes(sanitized.status)) delete withdrawn.status;
      Object.assign(sanitized, withdrawn);
    }

    // Marking a post published from the calendar counts as an employee-reported publication.
    if (["PUBLISHED", "POSTED"].includes(sanitized.status ?? "") && existing.publishingStatus !== "PUBLISHED") {
      Object.assign(sanitized, {
        publishingStatus: "PUBLISHED",
        verificationStatus: "EMPLOYEE_REPORTED",
        publishedBy: (req as any).userId,
        publishedAt: new Date(),
      });
    }

    // Version tracking for Frame.io style proofing
    if (sanitized.assetsLink && sanitized.assetsLink !== existing.assetsLink) {
      const versions = Array.isArray(existing.assetVersions) ? [...(existing.assetVersions as any[])] : [];
      versions.push({
        version: versions.length + 1,
        url: sanitized.assetsLink,
        mediaFiles: sanitized.mediaFiles || [sanitized.assetsLink],
        uploadedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        uploadedBy: (req as any).userId || "system",
        uploadedByName: (req as any).userName || "Team Member",
        note: body.versionNote || `Version ${versions.length + 1}`,
      });
      sanitized.assetVersions = versions;
    }

    // Update currentOwnerId based on stage if changed
    if (sanitized.status && sanitized.status !== existing.status && !sanitized.currentOwnerId) {
      sanitized.currentOwnerId = ownerForStage(sanitized.status, { ...existing, ...sanitized });
    }

    // Bi-directional Auto-Sync: create or update linked task if assignee was modified
    let targetTaskId = existing.linkedTaskId || sanitized.linkedTaskId;
    const newAssigneeCandidate = sanitized.assigneeId !== undefined
      ? sanitized.assigneeId
      : (sanitized.editorId !== undefined
        ? sanitized.editorId
        : (sanitized.videographerId !== undefined
          ? sanitized.videographerId
          : (sanitized.ideationAssignedTo !== undefined
            ? sanitized.ideationAssignedTo
            : sanitized.currentOwnerId || undefined)));

    const effectiveAssignee = (newAssigneeCandidate && newAssigneeCandidate !== "UNASSIGNED")
      ? newAssigneeCandidate
      : (sanitized.assigneeId || sanitized.editorId || sanitized.videographerId || sanitized.ideationAssignedTo || sanitized.currentOwnerId || existing.assigneeId || existing.editorId || existing.videographerId || existing.ideationAssignedTo);

    // An approved or published post has nothing left to produce, so it gets no new task.
    const finalStatus = sanitized.status ?? existing.status;
    const needsTask = ![...APPROVED_STATUSES, ...LIVE_STATUSES, "CANCELLED"].includes(finalStatus ?? "");
    const hasChanges = Object.keys(sanitized).some((key) => key in contentPostsTable);
    if (!hasChanges) return existing;
    if (!targetTaskId && needsTask && effectiveAssignee && effectiveAssignee !== "UNASSIGNED") {
      const effectiveClientId = sanitized.clientId || existing.clientId;
      const [clientProject] = effectiveClientId
        ? await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.clientId, effectiveClientId)).limit(1)
        : [];
      const [clientRow] = effectiveClientId
        ? await tx.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, effectiveClientId)).limit(1)
        : [];
      const postTitle = sanitized.title || existing.title || "Social Post";
      const linkedTaskTitle = clientRow?.companyName
        ? `[Content - ${clientRow.companyName}] ${postTitle}`
        : `[Content] ${postTitle}`;

      const [newTask] = await tx.insert(tasksTable).values({
        title: linkedTaskTitle,
        projectId: clientProject?.id || null,
        assigneeId: effectiveAssignee,
        dueDate: (sanitized.taskDueDate || sanitized.shootDate || sanitized.scheduledAt || existing.taskDueDate || existing.shootDate || existing.scheduledAt)
          ? new Date(sanitized.taskDueDate || sanitized.shootDate || sanitized.scheduledAt || existing.taskDueDate || existing.shootDate || existing.scheduledAt)
          : new Date(Date.now() + 5 * 86400000),
        status: taskStatusForPost(finalStatus) ?? "TODO",
        priority: "MEDIUM",
        approvalStatus: "APPROVED",
        description: `Auto-linked from Content Studio: ${postTitle}`,
        createdBy: (req as any).userId,
      }).returning();

      targetTaskId = newTask.id;
      sanitized.linkedTaskId = newTask.id;

      if (effectiveAssignee && effectiveAssignee !== (req as any).userId) {
        notify.push(() => NotificationService.createNotification({
          userId: effectiveAssignee,
          title: `📝 New Content Task Assigned: ${postTitle}`,
          message: `You were assigned to "${postTitle}" on the Content Calendar.`,
          type: "TASK",
          priority: "MEDIUM",
          actionUrl: `/content?postId=${contentId}`,
          referenceId: contentId,
          referenceType: "CONTENT",
          senderId: (req as any).userId,
        }));
      }
    } else if (targetTaskId) {
      const taskUpdates: Record<string, any> = {};

      if (sanitized.title !== undefined || sanitized.clientId !== undefined) {
        const effectiveClientId = sanitized.clientId !== undefined ? sanitized.clientId : existing.clientId;
        const [clientRow] = effectiveClientId
          ? await tx.select({ companyName: clientsTable.companyName }).from(clientsTable).where(eq(clientsTable.id, effectiveClientId)).limit(1)
          : [];
        const postTitle = sanitized.title !== undefined ? sanitized.title : (existing.title || "Social Post");
        taskUpdates.title = clientRow?.companyName
          ? `[Content - ${clientRow.companyName}] ${postTitle}`
          : `[Content] ${postTitle}`;
      }

      if (sanitized.clientId !== undefined && sanitized.clientId !== existing.clientId) {
        const [clientProject] = sanitized.clientId
          ? await tx.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.clientId, sanitized.clientId)).limit(1)
          : [];
        taskUpdates.projectId = clientProject?.id || null;
      }

      if (sanitized.taskDueDate !== undefined || sanitized.scheduledAt !== undefined || sanitized.shootDate !== undefined) {
        const effectiveDue = sanitized.taskDueDate ?? sanitized.shootDate ?? sanitized.scheduledAt ?? existing.taskDueDate ?? existing.shootDate ?? existing.scheduledAt;
        if (effectiveDue) {
          taskUpdates.dueDate = new Date(effectiveDue);
        }
      }

      if (newAssigneeCandidate !== undefined || sanitized.assigneeId !== undefined) {
        const rawTarget = newAssigneeCandidate !== undefined ? newAssigneeCandidate : sanitized.assigneeId;
        const targetAssignee = (!rawTarget || rawTarget === "UNASSIGNED" || rawTarget === "__none__") ? null : rawTarget;
        taskUpdates.assigneeId = targetAssignee;
        taskUpdates.approvalStatus = "APPROVED";

        if (targetAssignee && targetAssignee !== (req as any).userId && targetAssignee !== existing.assigneeId) {
          notify.push(() => NotificationService.createNotification({
            userId: targetAssignee,
            title: `📝 Content Task Assigned: ${sanitized.title || existing.title || "Social Post"}`,
            message: `You were assigned to "${sanitized.title || existing.title || "Content Post"}" on the Content Calendar.`,
            type: "TASK",
            priority: "MEDIUM",
            actionUrl: `/content?postId=${contentId}`,
            referenceId: contentId,
            referenceType: "CONTENT",
            senderId: (req as any).userId,
          }));
        }
      }

      if (Object.keys(taskUpdates).length > 0) {
        await tx.update(tasksTable).set(taskUpdates).where(eq(tasksTable.id, targetTaskId));
      }
    }

    // The task follows the post's stage in the same transaction.
    return updatePost(tx, existing, sanitized, (req as any).userId);
  });
  for (const send of notify) void send().catch(() => {});

  return res.json(saved);
}));

// ─── POST /api/content/:id/comments/pin ───────────────────────
router.post("/:id/comments/pin", requirePermission("content.edit"), validateBody(PinContentCommentBody), asyncHandler(async (req, res) => {
  const contentId = req.params.id as string;
  const { comment, timestampSec, frameCoordX, frameCoordY, version } = req.body || {};

  if (!comment || typeof comment !== "string") {
    throw createError("Comment text is required", 400);
  }

  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);

  const newComment = {
    id: crypto.randomUUID(),
    userId: (req as any).userId,
    authorName: (req as any).userName || "Team Member",
    comment,
    timestampSec: timestampSec !== undefined && timestampSec !== null ? Number(timestampSec) : null,
    frameCoordX: frameCoordX !== undefined && frameCoordX !== null ? Number(frameCoordX) : null,
    frameCoordY: frameCoordY !== undefined && frameCoordY !== null ? Number(frameCoordY) : null,
    version: version || null,
    createdAt: new Date().toISOString(),
  };

  const [updated] = await db
    .update(contentPostsTable)
    .set({ comments: appendComment(newComment) as any })
    .where(eq(contentPostsTable.id, contentId))
    .returning();
  if (!updated) throw createError("Content post not found", 404);

  return res.status(201).json({ success: true, comment: newComment, post: updated });
}));

// Team comments can be removed by their author or a manager; the client's feedback stays on record.
router.delete("/:id/comments/:commentId", requirePermission("content.edit"), asyncHandler(async (req, res) => {
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);

  const isManager = isManagerOrAdmin((req as any).userSystemRole, Boolean((req as any).userIsDelegatedAdmin), (req as any).userRole);
  // The whole list is written back, so the post stays locked meanwhile: a comment added at the same moment is not lost.
  await db.transaction(async (tx) => {
    const post = await lockPost(tx, contentId);
    const comments = listOf(post.comments) as any[];
    const target = comments.find((c) => c.id === req.params.commentId);
    if (!target) throw createError("Comment not found", 404);
    if (target.userId === null) throw createError("Client comments cannot be removed", 403);
    if (!isManager && target.userId !== (req as any).userId) {
      throw createError("Forbidden: You can only remove your own comments", 403);
    }
    await tx
      .update(contentPostsTable)
      .set({ comments: comments.filter((c) => c !== target) as any })
      .where(eq(contentPostsTable.id, contentId));
  });
  return res.status(204).send();
}));

// ─── DELETE /api/content/:id ──────────────────────────────────
router.delete("/:id", requirePermission("content.delete"), asyncHandler(async (req, res) => {
  const requesterSystemRole = (req as any).userSystemRole;
  const requesterRole = (req as any).userRole;
  const isDelegatedAdmin = Boolean((req as any).userIsDelegatedAdmin);
  const isManager = isManagerOrAdmin(requesterSystemRole, isDelegatedAdmin, requesterRole);

  if (!isManager) {
    throw createError("Forbidden: Only managers and administrators can delete content posts", 403);
  }

  const contentId = req.params.id as string;
  const [existing] = await db
    .select({ linkedTaskId: contentPostsTable.linkedTaskId })
    .from(contentPostsTable)
    .where(eq(contentPostsTable.id, contentId));

  await db.delete(contentPostsTable).where(eq(contentPostsTable.id, contentId));
  if (existing?.linkedTaskId) {
    // The linked production task goes with the post; tasks are soft-deleted (D-07).
    const now = new Date();
    await db
      .update(tasksTable)
      .set({ deletedAt: now, deletedBy: (req as any).userId ?? null, updatedAt: now })
      .where(and(eq(tasksTable.id, existing.linkedTaskId), isNull(tasksTable.deletedAt)))
      .catch(() => {});
  }
  return res.status(204).send();
}));

// ─── Approval Routes (2-Step: Manager First, Then Client) ──────────────────────
router.post("/:id/internal-approve", requirePermission("content.edit"), validateBody(InternalApproveContentPostBody), asyncHandler(async (req, res) => {
  assertMayDecide(req, "approval");
  const userId = (req as any).userId ?? null;
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);

  // Stage gate: only a post that is IN_REVIEW can be internally approved. It stays there, now waiting for the client.
  const { row, isNew } = await db.transaction(async (tx) => {
    const post = await lockPost(tx, contentId);
    assertOpenedVersion(post, req.body?.version);
    assertApprovable(post.status, "internally approved");
    // Already approved by a manager: the first approver stays on record and nobody is told twice. After a client's
    // refusal the approval counts anew, because it asks the client again.
    const clientRefused = ["REJECTED", "NEEDS_CHANGES"].includes(post.approvalStatus ?? "");
    if (post.internalApprovalStatus === "APPROVED" && !clientRefused) return { row: post, isNew: false };
    const approved = await updatePost(tx, post, {
      internalApprovalStatus: "APPROVED",
      internalApprovedBy: userId,
      internalApprovedAt: new Date(),
      status: "IN_REVIEW", // Ready for Client Approval
      approvalStatus: "PENDING", // Client approval pending
      needsRevision: "false",
      rejectionNote: null,
    }, userId);
    return { row: approved, isNew: true };
  });
  if (!isNew) return res.json({ success: true, post: row });

  // Notify Admins & Managers that internal approval was granted and post is ready for client
  await NotificationService.notifyAdminsAndManagers({
    type: "CONTENT_INTERNAL_APPROVED",
    title: `✅ Manager Approved: ${row.title || "Content Post"}`,
    message: `Internally approved by manager. Now ready for client approval and final scheduling.`,
    actionUrl: `/content?postId=${row.id}`,
    referenceId: row.id,
    referenceType: "CONTENT",
  }).catch(() => {});

  return res.json({ success: true, post: row });
}));

/**
 * Records manager and client approval together and completes the linked task. Only a post in review can be approved, and
 * only the version the approver saw when the request names one.
 */
function approveFully(contentId: string, actorId: string | null, action: string, openedVersion: unknown) {
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);
  return db.transaction(async (tx) => {
    const post = await lockPost(tx, contentId);
    assertOpenedVersion(post, openedVersion);
    assertApprovable(post.status, action);
    return updatePost(tx, post, fullApproval(actorId), actorId);
  });
}

router.post("/:id/client-approve", requirePermission("content.edit"), validateBody(ClientApproveContentPostBody), asyncHandler(async (req, res) => {
  assertMayDecide(req, "approval");
  const row = await approveFully(req.params.id as string, (req as any).userId ?? null, "approved by the client", req.body?.version);

  // Notify Admins & Managers
  await NotificationService.notifyAdminsAndManagers({
    type: "CONTENT_CLIENT_APPROVED",
    title: `🎉 Client Approved: ${row.title || "Content Post"}`,
    message: `Post approved by client and scheduled for ${row.scheduledAt ? row.scheduledAt.split("T")[0] : "publishing"}!`,
    actionUrl: `/content?postId=${row.id}`,
    referenceId: row.id,
    referenceType: "CONTENT",
  }).catch(() => {});

  return res.json({ success: true, post: row });
}));

// Route to check upcoming scheduled posts (1-2 days before posting date) that require Manager Approval
router.post("/check-upcoming-approvals", requirePermission("content.view"), asyncHandler(async (_req, res) => {
  const p = contentPostsTable;
  // The date window stays in JS: a batch upload stores the date as it was typed, so not every value is YYYY-MM-DD.
  const allPosts = await db
    .select({ id: p.id, title: p.title, scheduledAt: p.scheduledAt, internalApprovalStatus: p.internalApprovalStatus })
    .from(p)
    .where(and(isNotNull(p.scheduledAt), sql`${p.internalApprovalStatus} IS DISTINCT FROM 'APPROVED'`))
    .orderBy(p.createdAt, p.id);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const twoDaysFromNow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 23, 59, 59, 999);

  const pendingApprovalPosts = allPosts.filter((p) => {
    if (!p.scheduledAt) return false;
    if (p.internalApprovalStatus === "APPROVED") return false;
    const sched = new Date(p.scheduledAt);
    return sched >= startOfToday && sched <= twoDaysFromNow;
  });

  // Notify managers for each urgent post
  for (const p of pendingApprovalPosts.slice(0, 5)) {
    const schedDate = p.scheduledAt ? p.scheduledAt.split("T")[0] : "upcoming";
    await NotificationService.notifyAdminsAndManagers({
      type: "CONTENT_IN_REVIEW",
      priority: "HIGH",
      title: `⏰ Urgent Content Approval: ${p.title || "Post"}`,
      message: `Scheduled for ${schedDate} (within 1-2 days). Manager approval required before sending to client!`,
      actionUrl: `/content?postId=${p.id}`,
      referenceId: p.id,
      referenceType: "CONTENT",
    }).catch(() => {});
  }

  return res.json({
    success: true,
    totalUrgent: pendingApprovalPosts.length,
    urgentPosts: pendingApprovalPosts.map(p => ({ id: p.id, title: p.title, scheduledAt: p.scheduledAt })),
  });
}));

router.post("/:id/approve", requirePermission("content.edit"), validateBody(ApproveContentPostBody), asyncHandler(async (req, res) => {
  assertMayDecide(req, "approval");
  return res.json(await approveFully(req.params.id as string, (req as any).userId ?? null, "approved", req.body?.version));
}));

router.post("/:id/reject", requirePermission("content.edit"), validateBody(RejectContentPostBody), asyncHandler(async (req, res) => {
  assertMayDecide(req, "rejection");
  const { note, version } = (req.body || {}) as { note?: string; version?: unknown };
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 2000)) {
    throw createError("note must be text of at most 2000 characters", 400, "VALIDATION_ERROR", "note");
  }
  // Stage gate: a rejection only makes sense while the post is waiting for approval (IN_REVIEW). The post and its task
  // go back to the editor; sending it for review again starts a fresh round.
  const actorId = (req as any).userId ?? null;
  const row = await db.transaction(async (tx) => {
    const post = await lockPost(tx, contentId);
    assertOpenedVersion(post, version);
    assertApprovable(post.status, "rejected");
    const changes = {
      ...stageChanges(post, "PRODUCTION"),
      ...sendBackChanges(post),
      approvalStatus: "REJECTED",
      internalApprovalStatus: "REJECTED",
      rejectionNote: note ?? null,
    };
    const owner = ownerForStage("PRODUCTION", post);
    return updatePost(tx, post, changes, actorId, { rejectionReason: note ?? null, ...(owner ? { assigneeId: owner } : {}) });
  });
  return res.json(row);
}));

// ─── Share Calendar Routes ────────────────────────────────────
router.post("/shares", requirePermission("content.create"), validateBody(CreateCalendarShareBody), asyncHandler(async (req, res) => {
  const { clientId, label, expiresAt, rotate } = req.body;
  if (!clientId) throw createError("clientId is required", 400);
  if (!isValidUUID(clientId)) {
    throw createError("Invalid clientId format", 400);
  }

  const sanitized = sanitizeAndValidate({ clientId, label, expiresAt }, {
    uuids: ["clientId"],
    dates: ["expiresAt"],
  });
  await assertClientAccess(req, sanitized.clientId);

  const { randomUUID } = await import("crypto");

  const [existingShare] = await db
    .select()
    .from(clientCalendarSharesTable)
    .where(eq(clientCalendarSharesTable.clientId, sanitized.clientId))
    .limit(1);

  if (existingShare) {
    // The link a client already holds must keep working: an existing share is returned as it is, and only
    // `rotate: true` issues a new token. A revoked share cannot be reused (its token was withdrawn on purpose),
    // so asking for one again issues a fresh token.
    const wantsRotate = rotate === true || String(existingShare.isRevoked) === "true";
    const metadata: Record<string, unknown> = {};
    if (sanitized.label !== undefined) metadata.label = sanitized.label;
    if (sanitized.expiresAt !== undefined) metadata.expiresAt = sanitized.expiresAt;
    if (!wantsRotate && Object.keys(metadata).length === 0) {
      return res.status(200).json(existingShare);
    }
    const [updatedShare] = await db
      .update(clientCalendarSharesTable)
      .set(
        wantsRotate
          ? {
              shareToken: randomUUID(),
              label: sanitized.label ?? existingShare.label ?? null,
              expiresAt: sanitized.expiresAt ?? null,
              isRevoked: "false",
              createdAt: new Date(),
            }
          : metadata,
      )
      .where(eq(clientCalendarSharesTable.id, existingShare.id))
      .returning();

    return res.status(200).json(updatedShare);
  }

  const shareId = randomUUID();
  const shareToken = randomUUID();

  const [share] = await db
    .insert(clientCalendarSharesTable)
    .values({
      id: shareId,
      clientId: sanitized.clientId,
      shareToken,
      label: sanitized.label ?? null,
      expiresAt: sanitized.expiresAt ?? null,
      isRevoked: "false",
    })
    .returning();

  return res.status(201).json(share);
}));

router.get("/shares", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const { clientId } = req.query;
  if (clientId !== undefined) {
    if (typeof clientId !== "string") throw createError("Invalid clientId format", 400);
    await assertClientAccess(req, clientId);
  }
  const allowedClients = await accessibleClientIds(req);
  const shareScope = [];
  if (clientId) shareScope.push(eq(clientCalendarSharesTable.clientId, clientId as string));
  if (allowedClients) {
    if (allowedClients.length === 0) return res.json([]);
    shareScope.push(inArray(clientCalendarSharesTable.clientId, allowedClients));
  }
  const shares = await db
    .select()
    .from(clientCalendarSharesTable)
    .where(shareScope.length ? and(...shareScope) : undefined);
  // The share token is a credential: only managers see it. Everyone else gets metadata only.
  const canSeeTokens = isManagerOrAdmin(
    (req as any).userSystemRole,
    Boolean((req as any).userIsDelegatedAdmin),
    (req as any).userRole,
  );
  return res.json(shares.map((share) => {
    if (canSeeTokens) return share;
    const { shareToken: _token, ...metadata } = share as Record<string, unknown>;
    return metadata;
  }));
}));

// Loads a share link and verifies the caller may manage the client it belongs to.
async function loadShareForManagement(req: any, id: string) {
  if (!isValidUUID(id)) throw createError("Invalid share ID format", 400);
  const [share] = await db.select().from(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.id, id));
  if (!share) throw createError("Share link not found", 404);
  await assertClientAccess(req, share.clientId);
  return share;
}

router.post("/shares/:id/regenerate", requirePermission("content.create"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  await loadShareForManagement(req, id);
  const { randomUUID } = await import("crypto");
  const newShareToken = randomUUID();

  const [updated] = await db
    .update(clientCalendarSharesTable)
    .set({
      shareToken: newShareToken,
      isRevoked: "false",
    })
    .where(eq(clientCalendarSharesTable.id, id))
    .returning();

  if (!updated) throw createError("Share link not found", 404);
  return res.json(updated);
}));

router.patch("/shares/:id", requirePermission("content.edit"), validateBody(UpdateCalendarShareBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  const share = await loadShareForManagement(req, id);
  const { label, expiresAt, isRevoked } = req.body ?? {};

  const updateData: any = {};
  if (label !== undefined) updateData.label = label === null ? null : String(label).slice(0, 200);
  if (expiresAt !== undefined) {
    const expiry = expiresAt ? new Date(expiresAt) : null;
    if (expiry && isNaN(expiry.getTime())) throw createError("Invalid expiresAt", 400);
    updateData.expiresAt = expiry;
  }
  if (isRevoked !== undefined) updateData.isRevoked = String(isRevoked);
  if (Object.keys(updateData).length === 0) return res.json(share);

  const [updated] = await db
    .update(clientCalendarSharesTable)
    .set(updateData)
    .where(eq(clientCalendarSharesTable.id, id))
    .returning();

  if (!updated) throw createError("Share link not found", 404);
  return res.json(updated);
}));

router.delete("/shares/:id", requirePermission("content.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  await loadShareForManagement(req, id);
  await db.delete(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.id, id));
  return res.status(204).send();
}));

// ─── Phase 3: Creative Versioning, Final Upload, Publishing & Verification ───

router.get("/:id/versions", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  if (!isValidUUID(postId)) throw createError("Invalid content ID format", 400);

  const [versions, comments, users] = await Promise.all([
    db
      .select()
      .from(creativeVersionsTable)
      .where(eq(creativeVersionsTable.contentPostId, postId))
      .orderBy(desc(creativeVersionsTable.versionNumber)),
    db
      .select()
      .from(creativeFileCommentsTable)
      .where(eq(creativeFileCommentsTable.contentPostId, postId))
      .orderBy(desc(creativeFileCommentsTable.createdAt)),
    db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u.name]));
  const commentsByVersion = new Map<string, any[]>();
  for (const c of comments) {
    const arr = commentsByVersion.get(c.versionId) ?? [];
    arr.push({ ...c, userName: c.userId ? (userMap.get(c.userId) ?? "Team Member") : "Guest" });
    commentsByVersion.set(c.versionId, arr);
  }

  return res.json(
    versions.map((v) => ({
      ...v,
      uploadedByName: v.uploadedBy ? (userMap.get(v.uploadedBy) ?? "Unknown") : "Unknown",
      comments: commentsByVersion.get(v.id) ?? [],
    })),
  );
}));

router.post("/:id/versions", requirePermission("content.edit"), validateBody(CreateContentVersionBody), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  if (!isValidUUID(postId)) throw createError("Invalid content ID format", 400);

  const actorId = (req as any).userId;
  const { fileUrl, fileName, fileType, stage, thumbnailUrl, sourceFileUrl, note } = req.body ?? {};
  if (!fileUrl || !String(fileUrl).trim()) {
    throw createError("fileUrl is required to upload a creative version", 400);
  }
  assertText(req.body, ["fileName", "fileType", "stage", "note"]);
  assertDeliveryLinks(req.body, ["fileUrl", "thumbnailUrl", "sourceFileUrl"]);

  const result = await db.transaction(async (tx) => {
    const post = await lockPost(tx, postId);
    assertCreativeMayChange(post);

    const existingVersions = await tx
      .select({ versionNumber: creativeVersionsTable.versionNumber })
      .from(creativeVersionsTable)
      .where(eq(creativeVersionsTable.contentPostId, postId));
    const nextVersionNo = existingVersions.length > 0
      ? Math.max(...existingVersions.map((v) => v.versionNumber)) + 1
      : 1;

    // Replacing what was approved withdraws the approval and sends the post back to review.
    const withdrawn = await withdrawApproval(tx, post, `Superseded by new creative version V${nextVersionNo}`);
    const wasApproved = withdrawn.approvalStatus === "PENDING";

    const [created] = await tx
      .insert(creativeVersionsTable)
      .values({
        contentPostId: postId,
        versionNumber: nextVersionNo,
        stage: stage || "DRAFT",
        fileUrl: String(fileUrl).trim(),
        fileName: fileName || null,
        fileType: fileType || null,
        thumbnailUrl: thumbnailUrl || null,
        sourceFileUrl: sourceFileUrl || null,
        uploadedBy: actorId,
        note: note || null,
        approvalStatus: "PENDING",
      })
      .returning();

    const url = String(fileUrl).trim();
    const updatedPost = await updatePost(tx, post, { assetsLink: url, mediaFiles: [url], mediaUrls: [url], ...withdrawn }, actorId);

    await tx.insert(workflowOutboxTable).values({
      eventType: wasApproved ? "CREATIVE_VERSION_INVALIDATED_APPROVAL" : "CREATIVE_VERSION_UPLOADED",
      entityType: "CONTENT",
      entityId: postId,
      payload: { versionId: created.id, versionNumber: nextVersionNo, wasApproved, uploadedBy: actorId },
      idempotencyKey: `creative_ver:${postId}:v${nextVersionNo}`,
    });

    return { version: created, post: updatedPost, approvalInvalidated: wasApproved };
  });

  return res.status(201).json(result);
}));

router.post("/:id/versions/:versionId/comments", requirePermission("content.view"), validateBody(CreateContentVersionCommentBody), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  const versionId = req.params.versionId as string;
  if (!isValidUUID(postId) || !isValidUUID(versionId)) {
    throw createError("Invalid content or version ID format", 400);
  }
  const { comment, timestampSec, coordX, coordY } = req.body ?? {};
  if (!comment || !String(comment).trim()) throw createError("Comment text is required", 400);
  // The time and the place are stored as whole numbers.
  const whole = (value: unknown) => (typeof value === "number" ? Math.round(value) : null);

  const [created] = await db
    .insert(creativeFileCommentsTable)
    .values({
      contentPostId: postId,
      versionId,
      userId: (req as any).userId,
      comment: String(comment).trim(),
      timestampSec: whole(timestampSec),
      coordX: whole(coordX),
      coordY: whole(coordY),
    })
    .returning();

  return res.status(201).json(created);
}));

router.post("/:id/final-upload", requireAnyPermission("content.edit", "publishing.publish", "publishing.manage"), validateBody(FinalUploadContentPostBody), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  if (!isValidUUID(postId)) throw createError("Invalid content ID format", 400);

  const actorId = (req as any).userId;
  const { finalFileName, finalFileType, finalFileVersion, finalStorageLocation } = req.body ?? {};
  assertText(req.body, ["finalFileName", "finalFileType", "finalFileVersion", "finalStorageLocation"]);
  const missing: string[] = [];
  if (!finalFileName?.trim()) missing.push("finalFileName");
  if (!finalFileType?.trim()) missing.push("finalFileType");
  if (!finalFileVersion?.trim()) missing.push("finalFileVersion");
  if (!finalStorageLocation?.trim()) missing.push("finalStorageLocation");
  if (missing.length > 0) {
    throw createError(`Final asset upload requires: ${missing.join(", ")}`, 400);
  }

  const location = String(finalStorageLocation).trim();
  const updated = await db.transaction(async (tx) => {
    const post = await lockPost(tx, postId);
    assertFinalUpload(post.status);
    // A final file that is not the approved creative has to be approved itself before it can be published.
    const isApprovedFile = [post.assetsLink, ...listOf(post.mediaFiles), ...listOf(post.mediaUrls)].includes(location);
    // Anything else becomes the post's creative, so it must be a link people can open, not the name of a folder.
    if (!isApprovedFile) assertDeliveryLinks({ finalStorageLocation: location }, ["finalStorageLocation"]);
    const replaced = isApprovedFile
      ? {}
      : {
          ...(await withdrawApproval(tx, post, "The final file differs from the approved creative")),
          assetsLink: location,
          mediaFiles: [location],
          mediaUrls: [location],
          assetVersions: versionsWithReplacement(post, location, { id: actorId, name: (req as any).userName }, "Final file"),
        };
    return updatePost(tx, post, {
      ...replaced,
      finalUploadStatus: "UPLOADED",
      finalFileName: String(finalFileName).trim(),
      finalFileType: String(finalFileType).trim(),
      finalFileVersion: String(finalFileVersion).trim(),
      finalStorageLocation: location,
      finalUploadedBy: actorId,
      finalUploadedAt: new Date(),
    }, actorId);
  });
  return res.json(updated);
}));

router.post("/:id/publish", requireAnyPermission("publishing.publish", "publishing.manage", "content.edit"), validateBody(PublishContentPostBody), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  if (!isValidUUID(postId)) throw createError("Invalid content ID format", 400);

  const actorId = (req as any).userId;
  const { publishedPlatform, publishedAccount, publishedUrl, platformPostId, publicationProofUrl, publishedAt } = req.body ?? {};
  assertText(req.body, ["publishedPlatform", "publishedAccount", "platformPostId", "publishedAt"]);
  assertDeliveryLinks(req.body, ["publishedUrl", "publicationProofUrl"]);
  // The year is NaN for an unreadable date; a mistyped one such as 20266 is a date the database cannot store.
  const publishedYear = publishedAt ? new Date(publishedAt).getUTCFullYear() : null;
  if (publishedYear !== null && !(publishedYear >= 2000 && publishedYear <= 9999)) {
    throw createError("The publishing date is not a valid date", 400, "VALIDATION_ERROR", "publishedAt");
  }

  const missing: string[] = [];
  if (!publishedPlatform?.trim()) missing.push("publishedPlatform");
  if (!publishedAccount?.trim()) missing.push("publishedAccount");
  if (!publishedUrl?.trim() && !platformPostId?.trim()) missing.push("publishedUrl or platformPostId");
  if (!publicationProofUrl?.trim()) missing.push("publicationProofUrl (screenshot or evidence)");
  const updated = await db.transaction(async (tx) => {
    const post = await lockPost(tx, postId);
    // A live post that is not verified yet may still get its link and proof (added after "Done", or corrected).
    const isLive = post.status === "PUBLISHED" || post.status === "POSTED";
    if (!isLive) {
      assertPublishable(post);
      if (post.finalUploadStatus !== "UPLOADED") {
        throw createError("Cannot publish: final asset has not been uploaded yet", 400);
      }
    }
    if (missing.length > 0) {
      throw createError(`Cannot mark published — missing required evidence: ${missing.join(", ")}`, 400);
    }
    return updatePost(tx, post, {
      publishingStatus: "PUBLISHED",
      publishedPlatform: String(publishedPlatform).trim(),
      publishedAccount: String(publishedAccount).trim(),
      publishedUrl: publishedUrl ? String(publishedUrl).trim() : null,
      platformPostId: platformPostId ? String(platformPostId).trim() : null,
      publicationProofUrl: String(publicationProofUrl).trim(),
      publishedBy: actorId,
      publishedAt: publishedAt ? new Date(publishedAt) : isLive && post.publishedAt ? post.publishedAt : new Date(),
      // Distinguish employee-reported publication from verified publication
      verificationStatus: "EMPLOYEE_REPORTED",
      status: isLive ? post.status : "PUBLISHED",
    }, actorId);
  });

  return res.json(updated);
}));

router.post("/:id/verify-publication", requireAnyPermission("publishing.manage", "approvals.approve"), asyncHandler(async (req, res) => {
  const postId = req.params.id as string;
  if (!isValidUUID(postId)) throw createError("Invalid content ID format", 400);

  const actorId = (req as any).userId;
  const updated = await db.transaction(async (tx) => {
    const post = await lockPost(tx, postId);
    if (post.status === "COMPLETED") {
      throw createError("This publication is already verified", 409, "INVALID_TRANSITION", "status");
    }
    const isLive = post.status === "PUBLISHED" || post.status === "POSTED";
    if (!isLive || post.publishingStatus !== "PUBLISHED" || (!post.publishedUrl && !post.platformPostId)) {
      throw createError("Cannot verify: post is not published with a live URL/identifier", 400);
    }
    // Four-eyes rule: whoever reported the publication cannot verify it. Only a root (SUPER_ADMIN, e.g. a
    // solo founder) may verify their own report.
    if (post.publishedBy && post.publishedBy === actorId && (req as any).userSystemRole !== "SUPER_ADMIN") {
      throw createError("Forbidden: You cannot verify a publication you reported yourself", 403);
    }
    return updatePost(tx, post, {
      verificationStatus: "SYSTEM_VERIFIED",
      verifiedBy: actorId,
      verifiedAt: new Date(),
      status: "COMPLETED",
    }, actorId);
  });

  return res.json(updated);
}));

router.post("/auto-assign-month", requirePermission("content.edit"), validateBody(AutoAssignContentMonthBody), asyncHandler(async (req, res) => {
  const actorId = (req as any).userId;
  const userRole = (req as any).userRole;
  const systemRole = (req as any).userSystemRole;
  const isDelegatedAdmin = Boolean((req as any).userIsDelegatedAdmin);
  if (!isManagerOrAdmin(systemRole, isDelegatedAdmin, userRole)) {
    throw createError("Forbidden: Only managers or admins can auto-assign content calendar tasks", 403);
  }

  const { month, clientId } = req.body || {};
  const result = await autoAssignMonthContentPosts({
    month: typeof month === "string" ? month : undefined,
    clientId: typeof clientId === "string" && clientId !== "ALL" ? clientId : undefined,
    actorId,
  });

  return res.json(result);
}));

// ─── GET /api/content/:id (kept last so it does not shadow the named routes above) ──
router.get("/:id", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const contentId = req.params.id as string;
  if (!isValidUUID(contentId)) throw createError("Invalid content ID format", 400);
  const [row] = await db
    .select(CONTENT_COLUMNS)
    .from(contentPostsTable)
    .leftJoin(clientsTable, eq(contentPostsTable.clientId, clientsTable.id))
    .where(and(eq(contentPostsTable.id, contentId), isNull(clientsTable.deletedAt)));
  if (!row) throw createError("Content post not found", 404);
  return res.json(row);
}));

export default router;
