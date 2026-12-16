/**
 * One definition of "finished" for tasks and projects, shared by the dashboard metrics (review 5.2-21).
 * Tasks historically end in either `DONE` (task board) or `COMPLETED` (older rows, project sync), so both count as
 * done everywhere. Projects only use `COMPLETED`.
 */
export const TASK_DONE_STATUSES: readonly string[] = ["DONE", "COMPLETED"];
export const PROJECT_COMPLETED_STATUS = "COMPLETED";
/** Project statuses that count as "delayed" in the health widget. */
export const PROJECT_STALLED_STATUSES: readonly string[] = ["CANCELLED", "ON_HOLD"];

export function isTaskDone(status: string | null | undefined): boolean {
  return TASK_DONE_STATUSES.includes(String(status ?? ""));
}

export function isProjectCompleted(status: string | null | undefined): boolean {
  return status === PROJECT_COMPLETED_STATUS;
}
