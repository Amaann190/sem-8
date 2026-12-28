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
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import {
  requirePermission,
  canManageEnabledSection,
  canManageTaskWorkspace,
  isManagerRole,
} from "../middleware/auth";
import { canEmployeeAccessTask } from "../middleware/taskAccess";
import { safeHttpUrl } from "../lib/htmlSafety";
import { upload, persistSmallUpload, discardUpload } from "./uploads";
import { mimeForExtension } from "../lib/uploadPolicy";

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
      const [linkedPost] = await db
        .select({
          id: contentPostsTable.id,
          mediaUrls: contentPostsTable.mediaUrls,
          coverImageUrl: contentPostsTable.coverImageUrl,
        })
        .from(contentPostsTable)
        .where(eq(contentPostsTable.linkedTaskId, sanitized.entityId));

      if (linkedPost) {
        const existingMedia = Array.isArray(linkedPost.mediaUrls) ? linkedPost.mediaUrls : [];
        const merged = Array.from(new Set([...existingMedia, sanitized.url]));
        await db
          .update(contentPostsTable)
          .set({
            mediaUrls: merged,
            mediaFiles: merged,
            ...(!linkedPost.coverImageUrl ? { coverImageUrl: sanitized.url } : {}),
          })
          .where(eq(contentPostsTable.id, linkedPost.id));
      }
    } catch (syncErr) {
      // Non-fatal sync
    }
  }
  return row;
}

// POST /api/attachments
router.post("/", requirePermission("attachments.upload"), asyncHandler(async (req, res) => {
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
  asyncHandler(async (req, _res, next) => {
    const { entityType, entityId } = req.query as Record<string, string>;
    if (!entityType || !entityId) throw createError("entityType and entityId are required in the query", 400);
    if (!isValidUUID(entityId)) throw createError("Invalid entityId format", 400);
    const normalizedType = normalizeEntityType(entityType);
    await assertEntityAccess(req, normalizedType, entityId);
    (req as any).attachTarget = { entityType: normalizedType, entityId };
    next();
  }),
  upload.single("file"),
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

  await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, id));

  // Work removed from a task also leaves the content post it was synced to.
  if (normalizedType === "task" || normalizedType === "tasks") {
    const [post] = await db
      .select({ id: contentPostsTable.id, mediaUrls: contentPostsTable.mediaUrls, coverImageUrl: contentPostsTable.coverImageUrl })
      .from(contentPostsTable)
      .where(eq(contentPostsTable.linkedTaskId, attachment.entityId));
    if (post) {
      const media = (Array.isArray(post.mediaUrls) ? post.mediaUrls : []).filter((u) => u !== attachment.url);
      await db
        .update(contentPostsTable)
        .set({
          mediaUrls: media,
          mediaFiles: media,
          ...(post.coverImageUrl === attachment.url ? { coverImageUrl: media[0] ?? null } : {}),
        })
        .where(eq(contentPostsTable.id, post.id));
    }
  }
  return res.status(204).send();
}));

export default router;
