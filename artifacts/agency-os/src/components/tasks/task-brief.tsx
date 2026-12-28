import { isCompletedTask } from "./task-constants";
import type { TaskRow } from "./task-types";

/** What the manager wrote for the assignee, plus the remarks of the last "revisions requested". Read-only. */
export function TaskBrief({ task }: { task: TaskRow }) {
  const changes =
    task.approvalStatus !== "REJECTED" && task.status !== "IN_REVIEW" && !isCompletedTask(task.status)
      ? task.rejectionReason
      : null;
  const rows = [
    ["Objective", task.objective],
    ["Requirements", task.requirements],
    ["Notes", task.notes],
  ].filter(([, value]) => value?.trim());
  if (!changes && !task.assignmentNote?.trim() && rows.length === 0) return null;

  return (
    <div className="space-y-1.5 text-xs">
      {changes && (
        <p className="p-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/20 text-rose-800 dark:text-rose-300 whitespace-pre-wrap break-words">
          <span className="font-bold">Changes requested: </span>{changes}
        </p>
      )}
      {task.assignmentNote?.trim() && (
        <p className="p-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200 whitespace-pre-wrap break-words">
          <span className="font-bold">Note for you: </span>{task.assignmentNote}
        </p>
      )}
      {rows.map(([label, value]) => (
        <p key={label} className="text-muted-foreground whitespace-pre-wrap break-words">
          <span className="font-semibold text-foreground">{label}: </span>{value}
        </p>
      ))}
    </div>
  );
}
