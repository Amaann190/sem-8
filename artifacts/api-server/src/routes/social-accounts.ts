import { Router } from "express";
import { db } from "@workspace/db";
import { clientSocialAccountsTable, contentPostsTable } from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID, isPastDate } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { CreateSocialAccountBody, IgniteSocialPostsBody, UpdateSocialAccountBody } from "@workspace/api-zod";
import { assertClientAccess, accessibleClientIds } from "../lib/clientAccess";
import { safeHttpUrl, safeLinkOrUpload } from "../lib/htmlSafety";

const router = Router();

const PLATFORMS = ["INSTAGRAM", "FACEBOOK", "YOUTUBE", "LINKEDIN", "TWITTER", "TIKTOK", "PINTEREST"];

// Columns returned to the API. access_token is never exposed (nothing stores or uses OAuth tokens yet;
// when it does they must be encrypted at rest and stay server-side).
const SOCIAL_ACCOUNT_COLS = {
  id: clientSocialAccountsTable.id,
  clientId: clientSocialAccountsTable.clientId,
  platform: clientSocialAccountsTable.platform,
  handle: clientSocialAccountsTable.handle,
  pageId: clientSocialAccountsTable.pageId,
  profileUrl: clientSocialAccountsTable.profileUrl,
  isActive: clientSocialAccountsTable.isActive,
  createdAt: clientSocialAccountsTable.createdAt,
};

const WRITABLE_FIELDS = ["clientId", "platform", "handle", "pageId", "profileUrl", "isActive"] as const;

function sanitizeSocialAccount(body: any, isUpdate = false) {
  const picked: Record<string, unknown> = {};
  for (const key of WRITABLE_FIELDS) {
    if (body?.[key] !== undefined) picked[key] = body[key];
  }
  if (isUpdate) delete picked.clientId; // an account cannot be moved to another client
  if (!isUpdate) {
    if (!picked.clientId || !picked.platform) {
      throw createError("clientId and platform are required", 400);
    }
  }
  const result = sanitizeAndValidate(picked, {
    uuids: ["clientId"],
    enums: {
      platform: PLATFORMS,
    }
  });
  if (result.profileUrl !== undefined && result.profileUrl !== null) {
    const url = safeHttpUrl(result.profileUrl);
    if (!url) throw createError("profileUrl must be a valid http(s) URL", 400, undefined, "profileUrl");
    result.profileUrl = url;
  }
  if (result.isActive !== undefined && result.isActive !== null) {
    result.isActive = String(result.isActive) === "false" ? "false" : "true";
  }
  return result;
}

router.get("/", requirePermission("clients.view"), asyncHandler(async (req, res) => {
  const { clientId } = req.query as { clientId?: string };
  if (clientId && !isValidUUID(clientId)) {
    throw createError("Invalid clientId format", 400);
  }
  if (clientId) {
    await assertClientAccess(req, clientId);
    const rows = await db.select(SOCIAL_ACCOUNT_COLS).from(clientSocialAccountsTable).where(eq(clientSocialAccountsTable.clientId, clientId));
    return res.json(rows);
  }
  const allowed = await accessibleClientIds(req);
  if (allowed && allowed.length === 0) return res.json([]);
  const rows = allowed
    ? await db.select(SOCIAL_ACCOUNT_COLS).from(clientSocialAccountsTable).where(inArray(clientSocialAccountsTable.clientId, allowed))
    : await db.select(SOCIAL_ACCOUNT_COLS).from(clientSocialAccountsTable);
  return res.json(rows);
}));

router.post("/", requirePermission("clients.create"), validateBody(CreateSocialAccountBody), asyncHandler(async (req, res) => {
  const sanitized = sanitizeSocialAccount(req.body, false);
  await assertClientAccess(req, sanitized.clientId);
  const [row] = await db
    .insert(clientSocialAccountsTable)
    .values(sanitized)
    .returning(SOCIAL_ACCOUNT_COLS);
  return res.status(201).json(row);
}));

router.patch("/:id", requirePermission("clients.edit"), validateBody(UpdateSocialAccountBody), asyncHandler(async (req, res) => {
  const sanitized = sanitizeSocialAccount(req.body, true);
  const accountId = req.params.id as string;
  if (!isValidUUID(accountId)) throw createError("Invalid social account ID format", 400);
  const [existing] = await db.select({ clientId: clientSocialAccountsTable.clientId }).from(clientSocialAccountsTable).where(eq(clientSocialAccountsTable.id, accountId));
  if (!existing) throw createError("Not found", 404);
  await assertClientAccess(req, existing.clientId);
  if (Object.keys(sanitized).length === 0) throw createError("No updatable fields provided", 400);
  const [row] = await db
    .update(clientSocialAccountsTable)
    .set(sanitized)
    .where(eq(clientSocialAccountsTable.id, accountId))
    .returning(SOCIAL_ACCOUNT_COLS);
  if (!row) throw createError("Not found", 404);
  return res.json(row);
}));

router.delete("/:id", requirePermission("clients.delete"), asyncHandler(async (req, res) => {
  const accountId = req.params.id as string;
  if (!isValidUUID(accountId)) throw createError("Invalid social account ID format", 400);
  const [existing] = await db.select({ clientId: clientSocialAccountsTable.clientId }).from(clientSocialAccountsTable).where(eq(clientSocialAccountsTable.id, accountId));
  if (!existing) return res.status(204).send();
  await assertClientAccess(req, existing.clientId);
  await db.delete(clientSocialAccountsTable).where(eq(clientSocialAccountsTable.id, accountId));
  return res.status(204).send();
}));

router.post("/ignite", requirePermission("clients.edit"), validateBody(IgniteSocialPostsBody), asyncHandler(async (req, res) => {
  const { clientId, caption, platforms, scheduledAt, title, assetsLink } = req.body as {
    clientId: string;
    caption: string;
    platforms: string[];
    scheduledAt?: string;
    title?: string;
    assetsLink?: string;
  };
  if (!clientId || !caption || !platforms?.length) {
    throw createError("clientId, caption and platforms required", 400);
  }
  if (!isValidUUID(clientId)) {
    throw createError("Invalid clientId format", 400);
  }
  await assertClientAccess(req, clientId);
  let safeAssetsLink: string | undefined;
  if (assetsLink) {
    const url = safeLinkOrUpload(assetsLink);
    if (!url) throw createError("assetsLink must be a web link or an uploaded file", 400, undefined, "assetsLink");
    safeAssetsLink = url;
  }
  for (const plat of platforms) {
    if (!PLATFORMS.includes(plat)) {
      throw createError(`Invalid platform: ${plat}`, 400);
    }
  }

  // Validate scheduledAt date if provided
  let validatedScheduledAt: string | undefined = undefined;
  if (scheduledAt) {
    const parsed = sanitizeAndValidate({ d: scheduledAt }, { textDates: ["d"] });
    validatedScheduledAt = parsed.d;
    if (isPastDate(validatedScheduledAt)) {
      throw createError("Post Date cannot be earlier than today's date. Please select today or a future date.", 400);
    }
  }

  const rows = await db
    .insert(contentPostsTable)
    .values(
      platforms.map((platform) => ({
        clientId,
        platform,
        caption,
        title: title || undefined,
        scheduledAt: validatedScheduledAt || undefined,
        assetsLink: safeAssetsLink,
        // Scheduling needs the approvals of manager and client, so the posts start in review.
        status: "IN_REVIEW",
        contentType: "POST",
      })),
    )
    .returning();
  return res.status(201).json({ created: rows.length, posts: rows });
}));

export default router;
