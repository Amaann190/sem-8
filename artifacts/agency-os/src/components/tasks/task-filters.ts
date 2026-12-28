/**
 * Pure task filters and counts shared by the admin board, the workload feeds and the Workload page.
 *
 * One rule for "which tasks count": only APPROVED / MODIFIED / NOT_REQUIRED tasks (or tasks without an approval
 * status) are real work. PENDING, MANAGER_APPROVED and REJECTED requests are not, so they never feed the stat
 * chips, the daily feeds or the team matrix.
 */
import { isCompletedTask } from "./task-constants";
import { isDueToday, isOverdueTask } from "./task-dates";
import type { TaskRow } from "./task-types";

type ApprovalLike = { approvalStatus?: string | null };

export function isApprovedTask(task: ApprovalLike): boolean {
  const s = task.approvalStatus;
  return s === "APPROVED" || s === "MODIFIED" || s === "NOT_REQUIRED" || !s;
}

/** Requests waiting for a decision in the approval queue. */
export function isPendingApproval(task: ApprovalLike): boolean {
  return task.approvalStatus === "PENDING" || task.approvalStatus === "MANAGER_APPROVED";
}

export function approvedTasks<T extends ApprovalLike>(tasks: readonly T[]): T[] {
  return tasks.filter(isApprovedTask);
}

/** Search box + priority select. `includeAssignee` is off for the employee's own list. */
export function matchesTaskFilters(
  task: TaskRow,
  filters: { priority: string; query: string },
  includeAssignee = true,
): boolean {
  if (filters.priority !== "ALL" && task.priority !== filters.priority) return false;
  const q = filters.query.trim().toLowerCase();
  if (!q) return true;
  const people = includeAssignee ? [task.assigneeName, ...(task.coAssigneeNames ?? [])] : [];
  const fields = [task.title, ...people, task.clientName, task.projectName, task.subprojectName];
  return fields.some((f) => typeof f === "string" && f.toLowerCase().includes(q));
}

function parseCoAssignees(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Assigned as primary or co-assignee. */
export function isTaskAssignedTo(task: TaskRow, userId?: string | null): boolean {
  if (!userId) return false;
  if (task.assigneeId === userId) return true;
  return parseCoAssignees(task.coAssignees).includes(userId);
}

export interface TaskCounts {
  approved: number;
  done: number;
  inProgress: number;
  dueToday: number;
  overdue: number;
}

/** The numbers behind the stat chips. Pass the approved tasks. */
export function countTasks(tasks: readonly TaskRow[], today: string): TaskCounts {
  return {
    approved: tasks.length,
    done: tasks.filter((t) => isCompletedTask(t.status)).length,
    inProgress: tasks.filter((t) => t.status === "IN_PROGRESS").length,
    dueToday: tasks.filter((t) => !isCompletedTask(t.status) && isDueToday(t.dueDate, today)).length,
    overdue: tasks.filter((t) => isOverdueTask(t, today)).length,
  };
}

export interface TeamMemberWorkload<U> {
  user: U;
  tasks: TaskRow[];
  todayTasks: TaskRow[];
  pendingTasks: TaskRow[];
  completedTasks: TaskRow[];
  overdueTasks: TaskRow[];
  totalCount: number;
  completionRate: number;
}

/** Per-member buckets, busiest first. `tasks` must already be the approved tasks. */
export function buildTeamWorkload<U extends { id?: string | null }>(
  users: readonly U[],
  tasks: readonly TaskRow[],
  today: string,
): TeamMemberWorkload<U>[] {
  return users
    .map((user) => {
      const memberId = String(user?.id ?? "");
      const memberTasks = tasks.filter((t) => isTaskAssignedTo(t, memberId));
      const open = memberTasks.filter((t) => !isCompletedTask(t.status));
      const completed = memberTasks.filter((t) => isCompletedTask(t.status));
      return {
        user,
        tasks: memberTasks,
        todayTasks: open.filter((t) => isDueToday(t.dueDate, today)),
        pendingTasks: open,
        completedTasks: completed,
        overdueTasks: open.filter((t) => isOverdueTask(t, today)),
        totalCount: memberTasks.length,
        completionRate: memberTasks.length > 0 ? Math.round((completed.length / memberTasks.length) * 100) : 0,
      };
    })
    .sort((a, b) => b.todayTasks.length - a.todayTasks.length || b.pendingTasks.length - a.pendingTasks.length);
}

/** The three company-wide feeds of the Team Workload tab (approved tasks only). */
export function buildDailyFeeds(tasks: readonly TaskRow[], today: string) {
  const open = tasks.filter((t) => !isCompletedTask(t.status));
  return {
    todaysTasks: open.filter((t) => isDueToday(t.dueDate, today)),
    pendingTasks: open,
    overdueTasks: open.filter((t) => isOverdueTask(t, today)),
  };
}
