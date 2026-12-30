import { Router } from "express";
import { db, contentPostsTable, clientsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { CreateClientFeedbackBody } from "@workspace/api-zod";

const router = Router();

/** Longest accepted feedback comment (characters). */
export const MAX_FEEDBACK_COMMENT_LENGTH = 2000;

// POST /api/client/feedback — store content post feedback/comment
// Only users who can see content posts (`content.view`) may comment, and only on a post whose client still exists.
router.post("/feedback", requirePermission("content.view"), validateBody(CreateClientFeedbackBody, "postId and comment are required"), asyncHandler(async (req, res) => {
  const { postId, comment } = (req.body ?? {}) as { postId?: unknown; comment?: unknown };
  if (typeof postId !== "string" || typeof comment !== "string" || !postId || !comment.trim()) {
    throw createError("postId and comment are required", 400);
  }
  if (!isValidUUID(postId)) {
    throw createError("Invalid postId format", 400);
  }
  const text = comment.trim();
  if (text.length > MAX_FEEDBACK_COMMENT_LENGTH) {
    throw createError(`comment must be at most ${MAX_FEEDBACK_COMMENT_LENGTH} characters`, 400, "COMMENT_TOO_LONG", "comment");
  }
  const userId = (req as any).userId ?? null;

  // The post must exist and must be visible (its client is not soft-deleted), same rule as the content list.
  const [post] = await db
    .select({ id: contentPostsTable.id })
    .from(contentPostsTable)
    .leftJoin(clientsTable, eq(contentPostsTable.clientId, clientsTable.id))
    .where(and(eq(contentPostsTable.id, postId), isNull(clientsTable.deletedAt)))
    .limit(1);
  if (!post) throw createError("Post not found", 404);

  const newComment = {
    id: crypto.randomUUID(),
    userId,
    comment: text,
    createdAt: new Date().toISOString(),
  };

  // Atomic append: one UPDATE statement appends to whatever the column holds at that moment, so two concurrent
  // comments can never overwrite each other (the old code read the array, appended in memory and wrote it back).
  const appended = await db
    .update(contentPostsTable)
    .set({
      comments: sql`(CASE WHEN jsonb_typeof(${contentPostsTable.comments}::jsonb) = 'array' THEN ${contentPostsTable.comments}::jsonb ELSE '[]'::jsonb END || jsonb_build_array(${JSON.stringify(newComment)}::jsonb))::json`,
    })
    .where(eq(contentPostsTable.id, postId))
    .returning({ id: contentPostsTable.id });
  if (appended.length === 0) throw createError("Post not found", 404);

  return res.status(201).json(newComment);
}));

export default router;
