import { Router } from "express";
import { db } from "@workspace/db";
import {
  tasksTable,
  fileAttachmentsTable,
  contentPostsTable,
  clientsTable,
  projectsTable,
  invoicesTable,
  quotationsTable,
  proposalsTable,
  purchaseOrdersTable,
} from "@workspace/db/schema";
import { CreateAttachmentBody } from "@workspace/api-zod";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { logger } from "../lib/logger";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import {
  requirePermission,
  canManageEnabledSection,
  canManageTaskWorkspace,
  isManagerRole,
} from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";
import { canEmployeeAccessTask } from "../middleware/taskAccess";
import { safeHttpUrl } from "../lib/htmlSafety";
import { upload, persistSmallUpload, discardUpload } from "./uploads";
import { mimeForExtension } from "../lib/uploadPolicy";
import { scheduleUploadCleanup } from "../lib/storedFileCleanup";
import { PRE_APPROVAL, normalizeContentStatus } from "../lib/contentStages";
import { findPostForUpdate, listOf, updatePost, withdrawApproval, type ContentPost } from "../lib/contentMoves";
import type { DbTx } from "../lib/contentTaskStatus";

const router = Router();

const ENTITY_MODULES: Record<string, string> = {
  client: "clients",
  clients: "clients",
  project: "projects",
  projects: "projects",
  task: "tasks",
  tasks: "tasks",
  content: "content",
  invoice: "finance",
  invoices: "finance",
  quotation: "finance",
  quotations: "finance",
  proposal: "finance",
  proposals: "finance",
  purchase_order: "finance",
  "purchase-order": "finance",
  "work-report": "reports",
  leave: "leaves",
  attendance: "attendance",
};

function normalizeEntityType(entityType: unknown): string {
  const normalized = String(entityType ?? "").trim().toLowerCase();
  if (!ENTITY_MODULES[normalized]) {
    throw createError("Unsupported attachment entity type", 400);
  }
  return normalized;
}

function aliasesForEntity(entityType: string): string[] {
  const pairs: Record<string, string[]> = {
    client: ["client", "clients"],
    clients: ["client", "clients"],
    project: ["project", "projects"],
    projects: ["project", "projects"],
    task: ["task", "tasks"],
    tasks: ["task", "tasks"],
    invoice: ["invoice", "invoices"],
    invoices: ["invoice", "invoices"],
    quotation: ["quotation", "quotations"],
    quotations: ["quotation", "quotations"],
    proposal: ["proposal", "proposals"],
    proposals: ["proposal", "proposals"],
    purchase_order: ["purchase_order", "purchase-order"],
    "purchase-order": ["purchase_order", "purchase-order"],
  };
  return pairs[entityType] ?? [entityType];
}

// Tables used to verify that the target entity really exists before attaching to / reading from it.
const ENTITY_TABLES: Record<string, any> = {
  client: clientsTable,
  clients: clientsTable,
  project: projectsTable,
  projects: projectsTable,
  content: contentPostsTable,
  invoice: invoicesTable,
  invoices: invoicesTable,
  quotation: quotationsTable,
  quotations: quotationsTable,
  proposal: proposalsTable,
  proposals: proposalsTable,
  purchase_order: purchaseOrdersTable,
  "purchase-order": purchaseOrdersTable,
};

const INTERNAL_UPLOAD_URL = /^\/api(?:\/v1)?\/uploads\/[A-Za-z0-9._-]{1,200}$/;

/** Attachment URLs must be an uploaded file path or an absolute http(s) URL. Never javascript:/data:. */
function validateAttachmentUrl(raw: unknown): string {
  if (typeof raw !== "string") throw createError("url must be a string", 400, undefined, "url");
  const url = raw.trim();
  if (INTERNAL_UPLOAD_URL.test(url)) return url;
  const safe = safeHttpUrl(url);
  if (!safe) throw createError("url must be an uploaded file or a valid http(s) URL", 400, undefined, "url");
  return safe;
}

function validateAttachmentFilename(raw: unknown): string {
  if (typeof raw !== "string") throw createError("filename must be a string", 400, undefined, "filename");
  const name = raw.replace(/[\\/\u0000-\u001f]/g, "_").trim();
  if (!name || name.length > 255) throw createError("filename must be 1-255 characters", 400, undefined, "filename");
  return name;
}

/**
 * Verifies the caller may reach the entity. Returns true when the caller can manage everyone's
 * attachments on it, false when they may only manage the ones they uploaded themselves.
 */
async function assertEntityAccess(
  req: any,
  entityType: string,
  entityId: string,
): Promise<boolean> {
  const module = ENTITY_MODULES[entityType];

  const entityTable = ENTITY_TABLES[entityType];
  if (entityTable) {
    const [exists] = await db.select({ id: entityTable.id }).from(entityTable).where(eq(entityTable.id, entityId)).limit(1);
    if (!exists) throw createError("The item you are attaching to was not found", 404);
  }

  if (module === "tasks") {
    const isPrivileged =
      canManageTaskWorkspace(req.userSystemRole, req.userConfiguredModules, req.userRoleText) ||
      isManagerRole(req.userSystemRole) ||
      isManagerRole(req.userRole) ||
      Boolean(req.userIsDelegatedAdmin);
    if (isPrivileged) return true;

    // Same rule as opening the task itself: only its assignees (or the requester while pending).
    const [task] = await db
      .select({
        assigneeId: tasksTable.assigneeId,
        requestedBy: tasksTable.requestedBy,
        approvalStatus: tasksTable.approvalStatus,
        coAssignees: tasksTable.coAssignees,
      })
      .from(tasksTable)
      .where(and(eq(tasksTable.id, entityId), isNull(tasksTable.deletedAt)));

    if (!task) throw createError("Task not found", 404);

    if (!canEmployeeAccessTask(task, req.userId)) {
      throw createError("Forbidden: You do not have access to this task's attachments", 403);
    }
    // Assignees may view/add, but only manage (delete) what they uploaded themselves.
    return false;
  }

  if (!canManageEnabledSection(req.userSystemRole, module, req.userConfiguredModules)) {
    throw createError(`Forbidden: Enable the ${module} section to access these attachments`, 403);
  }
  return true;
}

// GET /api/attachments?entityType=task&entityId=xxx
router.get("/", requirePermission("attachments.view"), asyncHandler(async (req, res) => {
  const { entityType, entityId } = req.query as Record<string, string>;
  if (!entityType || !entityId) throw createError("entityType and entityId are required", 400);

  if (!isValidUUID(entityId)) {
    throw createError("Invalid entityId format", 400);
  }

  const normalizedType = normalizeEntityType(entityType);
  await assertEntityAccess(req, normalizedType, entityId);
  const result = await db
    .select()
    .from(fileAttachmentsTable)
    .where(and(
      inArray(fileAttachmentsTable.entityType, aliasesForEntity(normalizedType)),
      eq(fileAttachmentsTable.entityId, entityId),
    ))
    .orderBy(desc(fileAttachmentsTable.createdAt));
  return res.json(result);
}));

/** The content post a task works on, locked for a change. With several, the newest: the one the task list shows. */
async function lockLinkedPost(tx: DbTx, taskId: string): Promise<ContentPost | null> {
  const [linked] = await tx
    .select({ id: contentPostsTable.id })
    .from(contentPostsTable)
    .where(eq(contentPostsTable.linkedTaskId, taskId))
    .orderBy(desc(contentPostsTable.createdAt))
    .limit(1);
  return linked ? findPostForUpdate(tx, linked.id) : null;
}

/**
 * Lets a task's files change its post's creative, but only while the post is in production. What was approved or
 * published stays as it is: `creativeMayChange` would allow a change to an approved post because that takes the approval
 * back, and work on a task must not do that. In review, an approval already given is withdrawn, as when the post itself
 * is edited.
 */
async function changePostCreative(
  tx: DbTx,
  post: ContentPost,
  changes: Partial<Pick<ContentPost, "mediaUrls" | "mediaFiles" | "coverImageUrl">>,
  actorId: string | null,
): Promise<void> {
  if (!(PRE_APPROVAL as readonly string[]).includes(normalizeContentStatus(post.status))) return;
  const withdrawn = await withdrawApproval(tx, post, "The creative was changed after approval");
  await updatePost(tx, post, { ...changes, ...withdrawn }, actorId);
}

/** Inserts the attachment row (and syncs task artwork to the linked content post). Shared by both POST routes. */
async function createAttachment(
  req: any,
  input: { entityType: string; entityId: string; filename: string; url: string },
) {
  const sanitized = sanitizeAndValidate(input);
  const uploadedBy = req.userId ?? null;

  const [row] = await db.insert(fileAttachmentsTable).values({
    entityType: sanitized.entityType,
    entityId: sanitized.entityId,
    filename: sanitized.filename,
    url: sanitized.url,
    uploadedBy,
  }).returning();

  // If attached to a task, sync deliverable artwork directly to linked content studio post
  if (sanitized.entityType === "task") {
    try {
      await db.transaction(async (tx) => {
        const linkedPost = await lockLinkedPost(tx, sanitized.entityId);
        if (!linkedPost) return;
        const media = listOf(linkedPost.mediaUrls);
        if (media.includes(sanitized.url)) return;
        await changePostCreative(
          tx,
          linkedPost,
          {
            mediaUrls: [...media, sanitized.url],
            mediaFiles: Array.from(new Set([...listOf(linkedPost.mediaFiles), ...media, sanitized.url])),
            ...(!linkedPost.coverImageUrl ? { coverImageUrl: sanitized.url } : {}),
          },
          uploadedBy,
        );
      });
    } catch (err) {
      // The attachment is saved; the post is unchanged, its approval included.
      logger.warn({ err, taskId: sanitized.entityId }, "Could not add a task's file to its content post");
    }
  }
  return row;
}

// POST /api/attachments
router.post("/", requirePermission("attachments.upload"), validateBody(CreateAttachmentBody), asyncHandler(async (req, res) => {
  const { entityType, entityId, filename, url } = req.body as {
    entityType: string;
    entityId: string;
    filename: string;
    url: string;
  };
  if (!entityType || !entityId || !filename || !url) {
    throw createError("entityType, entityId, filename, and url are required", 400);
  }

  if (!isValidUUID(entityId)) {
    throw createError("Invalid entityId format", 400);
  }

  const normalizedType = normalizeEntityType(entityType);
  await assertEntityAccess(req, normalizedType, entityId);
  const row = await createAttachment(req, {
    entityType: normalizedType,
    entityId,
    filename: validateAttachmentFilename(filename),
    url: validateAttachmentUrl(url),
  });
  return res.status(201).json(row);
}));

// POST /api/attachments/upload?entityType=task&entityId=<id>   (multipart, field "file")
// Upload and attach in ONE request (FG-24). Access to the record is checked before the file is accepted, and if
// saving the attachment row fails the stored file is removed again, so a failed attach leaves no orphan file behind.
router.post(
  "/upload",
  requirePermission("attachments.upload"),
  tagGuard(asyncHandler(async (req, _res, next) => {
    const { entityType, entityId } = req.query as Record<string, string>;
    if (!entityType || !entityId) throw createError("entityType and entityId are required in the query", 400);
    if (!isValidUUID(entityId)) throw createError("Invalid entityId format", 400);
    const normalizedType = normalizeEntityType(entityType);
    await assertEntityAccess(req, normalizedType, entityId);
    (req as any).attachTarget = { entityType: normalizedType, entityId };
    next();
  }), { kind: "helper", name: "attachTarget" }),
  tagGuard(upload.single("file"), { kind: "helper", name: "upload" }),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) throw createError("No file uploaded", 400);
    const target = (req as any).attachTarget as { entityType: string; entityId: string };
    try {
      await persistSmallUpload(file);
      const row = await createAttachment(req, {
        entityType: target.entityType,
        entityId: target.entityId,
        filename: validateAttachmentFilename(file.originalname || file.filename),
        url: `/api/uploads/${file.filename}`,
      });
      return res.status(201).json({ ...row, size: file.size, mimetype: mimeForExtension(file.filename.split(".").pop() || "") });
    } catch (err) {
      await discardUpload(file.filename);
      throw err;
    }
  }),
);

// DELETE /api/attachments/:id
router.delete("/:id", requirePermission("attachments.upload"), asyncHandler(async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!isValidUUID(id)) {
    throw createError("Invalid attachment ID format", 400);
  }
  const [attachment] = await db
    .select()
    .from(fileAttachmentsTable)
    .where(eq(fileAttachmentsTable.id, id));
  if (!attachment) {
    throw createError("Attachment not found", 404);
  }

  const userId = (req as any).userId;
  const normalizedType = normalizeEntityType(attachment.entityType);
  const canManageAttachment = await assertEntityAccess(req, normalizedType, attachment.entityId);
  if (!canManageAttachment && attachment.uploadedBy !== userId) {
    throw createError("Forbidden: You can only delete attachments you uploaded", 403);
  }

  await db.transaction(async (tx) => {
    // The post is locked before the row goes, so it cannot be approved between the stage check and the change.
    const post = normalizedType === "task" || normalizedType === "tasks" ? await lockLinkedPost(tx, attachment.entityId) : null;
    await tx.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, id));

    // Work removed from a task also leaves the content post it was synced to. A post past production keeps it (see
    // changePostCreative), and its link then keeps the file.
    if (!post) return;
    const without = (list: unknown) => listOf(list).filter((u) => u !== attachment.url);
    const media = without(post.mediaUrls);
    const files = without(post.mediaFiles);
    const wasCover = post.coverImageUrl === attachment.url;
    if (!wasCover && media.length === listOf(post.mediaUrls).length && files.length === listOf(post.mediaFiles).length) return;
    await changePostCreative(
      tx,
      post,
      { mediaUrls: media, mediaFiles: files, ...(wasCover ? { coverImageUrl: media[0] ?? null } : {}) },
      userId ?? null,
    );
  });

  // The attachment is gone whatever happens to the file, which is removed later if nothing refers to it.
  scheduleUploadCleanup(attachment.url);
  return res.status(204).send();
}));

export default router;
