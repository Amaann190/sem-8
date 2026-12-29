/**
 * Every write that moves a content post goes through here: the post and its linked task are locked, the caller checks
 * the move against `contentStages`, and both rows change in the caller's transaction.
 */
import { contentPostsTable, creativeVersionsTable, fileAttachmentsTable, tasksTable } from "@workspace/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { isManagerRole } from "../middleware/auth";
import { APPROVED_STATUSES, LIVE_STATUSES, PRE_APPROVAL, normalizeContentStatus, statusName } from "./contentStages";
import { syncLinkedTask, type DbTx } from "./contentTaskStatus";
import { istDate } from "./ist";
import { isTaskDone } from "./statusConstants";

export type ContentPost = typeof contentPostsTable.$inferSelect;
type PostChanges = Record<string, unknown>;
type Task = typeof tasksTable.$inferSelect;

export function isManagerOrAdmin(
  systemRole?: string | null,
  isDelegatedAdmin?: boolean,
  userRole?: string | null,
): boolean {
  if (isDelegatedAdmin) return true;
  // Exact role matching (shared helper): substring matching would promote unrelated roles.
  const normalizedRole = String(userRole || "").trim().toUpperCase();
  return isManagerRole(systemRole) || normalizedRole === "ADMIN" || normalizedRole === "MANAGER";
}

export const listOf = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
const sameList = (a: unknown, b: unknown) => JSON.stringify(listOf(a)) === JSON.stringify(listOf(b));
const isPreApproval = (status: unknown) => (PRE_APPROVAL as readonly string[]).includes(normalizeContentStatus(status));

/**
 * Reads a post for a move and locks it until the transaction ends, so two people cannot both move it. The linked task is
 * locked first: a change on the Task Board also locks the task before the post, so the two paths cannot deadlock.
 */
export async function findPostForUpdate(tx: DbTx, postId: string): Promise<ContentPost | null> {
  const [link] = await tx
    .select({ taskId: contentPostsTable.linkedTaskId })
    .from(contentPostsTable)
    .where(eq(contentPostsTable.id, postId));
  if (!link) return null;
  if (link.taskId) await tx.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.id, link.taskId)).for("update");
  const [post] = await tx.select().from(contentPostsTable).where(eq(contentPostsTable.id, postId)).for("update");
  return post ?? null;
}

export async function lockPost(tx: DbTx, postId: string): Promise<ContentPost> {
  const post = await findPostForUpdate(tx, postId);
  if (!post) throw createError("Content post not found", 404);
  return post;
}

/**
 * 409 when the post is no longer the version the person had on screen, so nobody saves over or approves something they
 * have not seen. A caller that sends no version is not checked. Call it after `lockPost`.
 */
export function assertOpenedVersion(post: Pick<ContentPost, "version">, opened: unknown): void {
  if (opened === undefined) return;
  if (!Number.isInteger(opened)) {
    throw createError("version must be the version number of the post you opened", 400, "VALIDATION_ERROR", "version");
  }
  if (opened !== post.version) {
    throw createError(
      "Someone else changed this post after you opened it. Check the latest version, then save again.",
      409,
      "VERSION_CONFLICT",
      "version",
      { opened, current: post.version },
    );
  }
}

/** Writes the changes only if the post is still as it was read, counts its version up and brings the linked task along. */
export async function updatePost(
  tx: DbTx,
  post: ContentPost,
  changes: PostChanges,
  actorId: string | null,
  taskExtra?: Parameters<typeof syncLinkedTask>[3],
): Promise<ContentPost> {
  const row = await writePost(tx, post, changes);
  if (changes.status !== undefined) await syncLinkedTask(tx, row, actorId, taskExtra);
  return row;
}

async function writePost(tx: DbTx, post: ContentPost, changes: PostChanges): Promise<ContentPost> {
  const [row] = await tx
    .update(contentPostsTable)
    .set({ ...changes, version: sql`${contentPostsTable.version} + 1` } as any)
    .where(and(eq(contentPostsTable.id, post.id), eq(contentPostsTable.version, post.version)))
    .returning();
  if (!row) throw createError("The post changed while it was being updated; reload it and try again", 409, "CONFLICT");
  return row;
}

/** The person whose turn it is once a post reaches a stage (undefined: nobody is named for it). */
export function ownerForStage(status: unknown, post: Partial<ContentPost>): string | undefined {
  const s = normalizeContentStatus(status);
  const maker =
    s === "IDEA" || s === "SCRIPTING"
      ? post.ideationAssignedTo
      : s === "SHOOTING"
        ? post.videographerId
        : s === "PRODUCTION" || s === "DESIGNING"
          ? post.editorId
          : null;
  if (s === "IN_REVIEW") return post.approverId || undefined;
  return isPreApproval(s) ? maker || post.assigneeId || undefined : undefined;
}

/** Withdraws the approvals: what was approved has changed, or the post starts a fresh round of review. */
export function approvalReset(post: Pick<ContentPost, "clientApprovalStatus">): PostChanges {
  return {
    internalApprovalStatus: "PENDING",
    approvalStatus: "PENDING",
    rejectionNote: null,
    ...(post.clientApprovalStatus === "APPROVED" ? { clientApprovalStatus: "PENDING" } : {}),
  };
}

/**
 * What a move to a production stage does to the approvals. Reaching review starts a fresh round, and taking an approved
 * post back into production withdraws its approval. Between production stages the reviewer's feedback stays readable.
 */
export function stageChanges(post: ContentPost, to: string): PostChanges {
  if (!isPreApproval(to) || normalizeContentStatus(post.status) === to) return {};
  if (to === "IN_REVIEW") return { ...approvalReset(post), needsRevision: "false" };
  const underReview = post.status === "IN_REVIEW" || APPROVED_STATUSES.includes(post.status ?? "");
  return underReview ? { ...approvalReset(post), ...withdrawnUpload(post) } : {};
}

const withdrawnUpload = (post: ContentPost): PostChanges => (post.finalUploadStatus === "UPLOADED" ? { finalUploadStatus: "PENDING" } : {});

/** Whether somebody's approval is in force for the post as it is now. */
function approvalInForce(post: ContentPost): boolean {
  if (APPROVED_STATUSES.includes(post.status ?? "")) return true;
  // In production the flags only say what was decided about the previous version.
  if (isPreApproval(post.status) && post.status !== "IN_REVIEW") return false;
  return [post.internalApprovalStatus, post.approvalStatus, post.clientApprovalStatus].includes("APPROVED");
}

export function creativeDiffers(post: ContentPost, next: PostChanges): boolean {
  return (
    (next.assetsLink !== undefined && (next.assetsLink || null) !== (post.assetsLink || null)) ||
    (next.mediaFiles !== undefined && !sameList(next.mediaFiles, post.mediaFiles)) ||
    (next.mediaUrls !== undefined && !sameList(next.mediaUrls, post.mediaUrls))
  );
}

/**
 * Whether a post's creative may still change: not once it is live, because it is what went out. Changing the creative of
 * an approved post is possible, but takes the approval back (see `withdrawApproval`).
 */
export function creativeMayChange(post: Pick<ContentPost, "status">): boolean {
  return !LIVE_STATUSES.includes(post.status ?? "");
}

/** 409 when the creative of a live post would change. */
export function assertCreativeMayChange(post: Pick<ContentPost, "status">): void {
  if (!creativeMayChange(post)) {
    throw createError("This post is already published, so its creative cannot be replaced", 409, "INVALID_STATE", "assetsLink");
  }
}

/**
 * The one consequence of changing what people approved (creative, caption or client): the approvals are withdrawn, an
 * approved or scheduled post goes back to review, and older versions are marked as no longer approved. A recorded final
 * file is no longer the final one either way. A cancelled post loses its approvals too, but stays cancelled.
 */
export async function withdrawApproval(tx: DbTx, post: ContentPost, reason: string): Promise<PostChanges> {
  if (LIVE_STATUSES.includes(post.status ?? "")) return {};
  if (!approvalInForce(post)) return withdrawnUpload(post);
  await tx
    .update(creativeVersionsTable)
    .set({ isInvalidated: true, approvalStatus: "INVALIDATED", invalidatedReason: reason })
    .where(eq(creativeVersionsTable.contentPostId, post.id));
  return { ...approvalReset(post), ...withdrawnUpload(post), ...(post.status === "CANCELLED" ? {} : { status: "IN_REVIEW" }) };
}

interface AssetVersion {
  url?: string | null;
  mediaFiles?: string[] | null;
}

/**
 * The version history after the creative is replaced by one link. The creative that is replaced is added first when the
 * history does not hold it yet, so its links can still be found.
 */
export function versionsWithReplacement(post: ContentPost, url: string, by: { id: string | null; name?: string | null }, note: string): unknown[] {
  const versions: unknown[] = Array.isArray(post.assetVersions) ? [...(post.assetVersions as unknown[])] : [];
  const add = (link: string, files: string[], text: string, author: { id: string | null; name?: string | null }) => {
    const now = new Date().toISOString();
    versions.push({
      version: versions.length + 1,
      url: link,
      mediaFiles: files,
      uploadedAt: now,
      createdAt: now,
      uploadedBy: author.id || "system",
      uploadedByName: author.name || "Team Member",
      note: text,
    });
  };
  const known = new Set((versions as AssetVersion[]).flatMap((v) => [v?.url, ...listOf(v?.mediaFiles)]));
  const files = Array.from(new Set([...listOf(post.mediaFiles), ...listOf(post.mediaUrls)]));
  const previous = [post.assetsLink, ...files].filter((link): link is string => Boolean(link));
  if (previous.some((link) => !known.has(link))) add(previous[0], files.length ? files : previous, "Creative before it was replaced", { id: null });
  add(url, [url], note, by);
  return versions;
}

/** Manager and client approval in one step, stamped with who recorded it. */
export function fullApproval(actorId: string | null): PostChanges {
  const now = new Date();
  return {
    status: "ADMIN_APPROVED",
    approvalStatus: "APPROVED",
    internalApprovalStatus: "APPROVED",
    approvedBy: actorId,
    approvedAt: now,
    internalApprovedBy: actorId,
    internalApprovedAt: now,
    needsRevision: "false",
    rejectionNote: null,
  };
}

/** Sends a post that is under review back to the editor, with the remark on the task. */
export function sendBackChanges(post: ContentPost): PostChanges {
  const owner = ownerForStage("PRODUCTION", post);
  return { status: "PRODUCTION", needsRevision: "true", ...(owner ? { currentOwnerId: owner } : {}) };
}

/**
 * The other direction: a change on the Task Board moves the linked post. It follows the same rules as the content screens:
 *  - task to IN_REVIEW: a post in production goes to review, with the files of the task;
 *  - task done: the post is approved, only from IN_REVIEW and only by someone who may approve content;
 *  - task back to TODO / IN_PROGRESS: a post in review returns to production.
 * A post that is approved, scheduled or live is never pulled back: its task can only be reopened from the content calendar.
 * Runs in the transaction that updates the task, after that update.
 */
export async function syncPostFromTask(
  tx: DbTx,
  before: Pick<Task, "status" | "assigneeId" | "dueDate" | "deliverables">,
  after: Task,
  /** canApprove: may approve content, so may complete the task. isManager: a send-back is a revision request. */
  actor: { id: string | null; canApprove: boolean; isManager: boolean },
): Promise<void> {
  // A task linked to several posts moves the newest, the one the task list shows.
  const [post] = await tx
    .select()
    .from(contentPostsTable)
    .where(eq(contentPostsTable.linkedTaskId, after.id))
    .orderBy(desc(contentPostsTable.createdAt))
    .limit(1)
    .for("update");
  if (!post) return;

  const name = post.title ? `"${post.title}"` : "linked to this task";
  const stage = normalizeContentStatus(post.status);
  const settled = APPROVED_STATUSES.includes(stage) || LIVE_STATUSES.includes(stage);
  const statusChanged = before.status !== after.status;
  const wasDone = isTaskDone(before.status);
  const isDone = isTaskDone(after.status);
  let changes: PostChanges = {};

  if (statusChanged && settled && wasDone && !isDone) {
    throw createError(
      LIVE_STATUSES.includes(stage)
        ? `The post ${name} is already ${statusName(stage)}, so its task stays done. Create a new task for further work.`
        : `The post ${name} is already ${statusName(stage)}. To rework it, move the post back in the content calendar; its task reopens with it.`,
      409,
      "INVALID_TRANSITION",
      "status",
      { postId: post.id, postStatus: stage },
    );
  }

  if (statusChanged && isPreApproval(stage)) {
    if (isDone && !wasDone) {
      if (stage !== "IN_REVIEW") {
        throw createError(
          `The post ${name} is ${statusName(stage)}, not in review. Send it for review first; approving it completes this task.`,
          409,
          "INVALID_TRANSITION",
          "status",
          { postId: post.id, postStatus: stage },
        );
      }
      if (!actor.canApprove) {
        throw createError("Forbidden: Completing this task approves its content post, and you may not approve content. Ask a manager who can.", 403);
      }
      changes = fullApproval(actor.id);
    } else if (after.status === "IN_REVIEW") {
      const files = await tx
        .select({ url: fileAttachmentsTable.url })
        .from(fileAttachmentsTable)
        .where(and(inArray(fileAttachmentsTable.entityType, ["task", "tasks"]), eq(fileAttachmentsTable.entityId, after.id)));
      const media = listOf(post.mediaUrls);
      const added = files.map((f) => f.url).filter((url) => url && !media.includes(url));
      if (added.length > 0) {
        changes.mediaUrls = [...media, ...added];
        changes.mediaFiles = Array.from(new Set([...listOf(post.mediaFiles), ...media, ...added]));
        if (!post.coverImageUrl) changes.coverImageUrl = added[0];
      }
      if (stage !== "IN_REVIEW") {
        const owner = ownerForStage("IN_REVIEW", post);
        Object.assign(changes, stageChanges(post, "IN_REVIEW"), { status: "IN_REVIEW" }, owner ? { currentOwnerId: owner } : {});
      }
    } else if (stage === "IN_REVIEW" && (after.status === "IN_PROGRESS" || after.status === "TODO")) {
      changes = { ...stageChanges(post, "PRODUCTION"), ...sendBackChanges(post) };
      // A manager sending it back is a revision request; the maker taking it back is not.
      if (actor.isManager) changes.internalApprovalStatus = "CHANGES_REQUESTED";
      else changes.needsRevision = "false";
    }
  }

  // A link handed in with the task becomes the post's creative, but never replaces an approved or published one.
  const link = after.deliverables;
  if (isPreApproval(stage) && !isDone && link && link !== before.deliverables && /^https?:\/\//.test(link) && link !== post.assetsLink) {
    changes.assetsLink = link;
    Object.assign(changes, followAssetLink(post, link, changes));
  }
  if (creativeDiffers(post, changes)) {
    changes = { ...(await withdrawApproval(tx, post, "The creative was changed after approval")), ...changes };
  }

  if ((before.assigneeId || null) !== (after.assigneeId || null)) changes.assigneeId = after.assigneeId || null;
  if (after.dueDate && before.dueDate?.getTime() !== after.dueDate.getTime()) changes.taskDueDate = istDate(after.dueDate);
  if (Object.keys(changes).length > 0) await writePost(tx, post, changes);
}

/** The media lists the calendar and the client view read must follow a replaced or cleared asset link. */
export function followAssetLink(post: ContentPost, link: string | null, given: PostChanges = {}): PostChanges {
  const next: PostChanges = {};
  for (const key of ["mediaFiles", "mediaUrls"] as const) {
    const current = listOf(post[key]);
    if (given[key] === undefined && current.length === 1 && current[0] === post.assetsLink) next[key] = link ? [link] : [];
  }
  if (given.coverImageUrl === undefined && post.coverImageUrl && post.coverImageUrl === post.assetsLink) next.coverImageUrl = null;
  return next;
}
