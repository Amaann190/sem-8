import { db } from "@workspace/db";
import { tasksTable } from "@workspace/db/schema";
import { and, isNotNull, notInArray, sql, type SQL } from "drizzle-orm";
import { daysUntilDue } from "../lib/receivables";
import { isProjectCompleted, PROJECT_STALLED_STATUSES, TASK_DONE_STATUSES } from "../lib/statusConstants";

/** SQL form of `!isTaskDone(status)`: a task without a status is not done. */
export const taskNotDone: SQL = notInArray(sql`COALESCE(${tasksTable.status}, '')`, [...TASK_DONE_STATUSES]);

/** Unfinished tasks per project, for the tasks in `scope`. Projects without any are not in the map. */
export async function countIncompleteByProject(scope: SQL | undefined): Promise<Map<string, number>> {
  const rows = await db
    .select({ projectId: tasksTable.projectId, incomplete: sql<number>`count(*)::int` })
    .from(tasksTable)
    .where(and(scope, isNotNull(tasksTable.projectId), taskNotDone))
    .groupBy(tasksTable.projectId);
  return new Map(rows.map((r) => [r.projectId as string, r.incomplete]));
}

/** The health widget: past its due date, or due within 7 days with unfinished tasks, is at risk. */
export function computeProjectHealth(
  projects: Array<{ id: string; status: string | null; dueDate: Date | null }>,
  incompleteByProject: Map<string, number>,
  today: string,
) {
  const health = { onTrack: 0, atRisk: 0, delayed: 0, completed: 0, total: projects.length };
  for (const p of projects) {
    if (isProjectCompleted(p.status)) {
      health.completed++;
    } else if (PROJECT_STALLED_STATUSES.includes(p.status ?? "")) {
      health.delayed++;
    } else {
      const daysLeft = p.dueDate ? daysUntilDue(p.dueDate, today) : Infinity;
      if (daysLeft < 0 || (daysLeft <= 7 && (incompleteByProject.get(p.id) ?? 0) > 0)) health.atRisk++;
      else health.onTrack++;
    }
  }
  return health;
}
