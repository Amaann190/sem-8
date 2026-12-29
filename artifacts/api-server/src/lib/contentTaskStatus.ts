// Moves the task linked to a content post and writes the same task event a change on the Task Board writes, so Daily
// Operations counts work finished (or reopened) from the content screens.
import { db, tasksTable, taskEventsTable, usersTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { taskStatusForPost } from "./contentStages";
import { isTaskDone } from "./statusConstants";

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Brings the linked task to the status that belongs to the post's stage (see `taskStatusForPost`). Runs in the
 * transaction that moves the post, so the two never end up in different places. `extra` is written to the task as well.
 */
export async function syncLinkedTask(
  tx: DbTx,
  post: { status: string | null; linkedTaskId: string | null },
  actorId: string | null,
  extra: Partial<typeof tasksTable.$inferInsert> = {},
) {
  const taskId = post.linkedTaskId;
  const wanted = taskStatusForPost(post.status);
  if (!taskId || !wanted) return;
  const [before] = await tx
    .select({ status: tasksTable.status })
    .from(tasksTable)
    .where(and(eq(tasksTable.id, taskId), isNull(tasksTable.deletedAt)))
    .for("update");
  if (!before) return;

  const wasDone = isTaskDone(before.status);
  const isDone = isTaskDone(wanted);
  // DONE and COMPLETED mean the same; a finished task keeps the word it has.
  const status = wasDone && isDone ? before.status : wanted;
  const changed = status !== before.status;
  // Revision remarks belong to one round of review: resubmitting or completing the task clears them.
  const clearRemarks = changed && (isDone || status === "IN_REVIEW") ? { rejectionReason: null } : {};
  if (!changed && Object.keys(extra).length === 0) return;
  await tx
    .update(tasksTable)
    .set({ ...clearRemarks, ...extra, status, updatedAt: new Date() })
    .where(eq(tasksTable.id, taskId));
  if (!changed) return;

  const [actor] = actorId ? await tx.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, actorId)) : [];
  await tx.insert(taskEventsTable).values({
    id: crypto.randomUUID(),
    taskId,
    eventType: !wasDone && isDone ? "COMPLETED" : wasDone && !isDone ? "REOPENED" : "STATUS_CHANGED",
    actorId,
    actorName: actor?.name ?? null,
    fromStatus: before.status,
    toStatus: status,
    completedBy: isDone ? actorId : null,
    metadata: { source: "CONTENT" },
    occurredAt: new Date(),
  });
}
