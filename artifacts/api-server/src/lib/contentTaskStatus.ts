// Moves the task linked to a content post and writes the same task event a change on the Task Board writes, so Daily
// Operations counts work finished (or reopened) from the content screens.
import { db, tasksTable, taskEventsTable, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isTaskDone } from "./statusConstants";

export async function setLinkedTaskStatus(
  taskId: string,
  status: string,
  actorId: string | null,
  extra: Partial<typeof tasksTable.$inferInsert> = {},
) {
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ status: tasksTable.status }).from(tasksTable).where(eq(tasksTable.id, taskId)).for("update");
    if (!before) return;
    await tx.update(tasksTable).set({ ...extra, status, updatedAt: new Date() }).where(eq(tasksTable.id, taskId));
    if (before.status === status) return;

    const wasDone = isTaskDone(before.status);
    const isDone = isTaskDone(status);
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
  });
}
