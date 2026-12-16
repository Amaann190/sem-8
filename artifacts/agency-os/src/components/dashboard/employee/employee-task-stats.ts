import { addDaysToDateString, todayIST, toISTDateString } from "@/lib/ist";
import type { EmployeeSummary, MyTask } from "../dashboard-types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const isDone = (t: MyTask) => t.status === "COMPLETED" || t.status === "DONE";

/** The IST calendar day ("YYYY-MM-DD") of a due date, or null when there is none or it is not a date. */
export function dueDayIST(dueDate?: string | null): string | null {
  if (!dueDate) return null;
  const d = new Date(dueDate);
  return Number.isNaN(d.getTime()) ? null : toISTDateString(d);
}

/** "16 Dec" or "16 Dec 2026" from a "YYYY-MM-DD" string (no time zone involved). */
export function formatDay(day: string, withYear = false): string {
  const [y, m, d] = day.split("-").map(Number);
  const base = `${String(d).padStart(2, "0")} ${MONTHS[m - 1]}`;
  return withYear ? `${base} ${y}` : base;
}

export type EmployeeTaskStats = {
  totalTasks: number;
  doneTasks: number;
  runningTasks: number;
  approvedTasks: number;
  overdueTasks: number;
  dueToday: number;
  progressPct: number;
};

/**
 * Task counters for the employee dashboard. The server summary wins; when it is missing the counts are
 * derived from the task list using IST days, so a task due today is "due today" and never "overdue".
 * (`myTasks` is already limited to approved tasks by the server, so the approved fallback is its length.)
 */
export function computeTaskStats(myTasks: MyTask[], summary: EmployeeSummary = {}, today: string = todayIST()): EmployeeTaskStats {
  const totalTasks = myTasks.length;
  const doneTasks = summary.completedTasks ?? myTasks.filter(isDone).length;
  const runningTasks = summary.runningTasks ?? myTasks.filter((t) => t.status === "IN_PROGRESS").length;
  const approvedTasks = summary.approvedTasks ?? totalTasks;
  const overdueTasks =
    summary.overdueTasks ??
    myTasks.filter((t) => {
      const day = dueDayIST(t.dueDate);
      return !!day && day < today && !isDone(t);
    }).length;
  const dueToday =
    summary.tasksDueToday ??
    myTasks.filter((t) => dueDayIST(t.dueDate) === today && !isDone(t)).length;
  const progressPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  return { totalTasks, doneTasks, runningTasks, approvedTasks, overdueTasks, dueToday, progressPct };
}

export type DueLabel = { text: string; tone: "none" | "overdue" | "today" | "tomorrow" | "later" };

/** Label and tone for a due date, by IST day difference from `today`. */
export function dueLabel(dueDate?: string | null, today: string = todayIST()): DueLabel {
  const day = dueDayIST(dueDate);
  if (!day) return { text: "No due date", tone: "none" };
  if (day === today) return { text: "Due Today", tone: "today" };
  if (day === addDaysToDateString(today, 1)) return { text: "Due Tomorrow", tone: "tomorrow" };
  if (day < today) return { text: `Overdue · ${formatDay(day)}`, tone: "overdue" };
  return { text: `Due ${formatDay(day, true)}`, tone: "later" };
}

export const DUE_TONE_CLASS: Record<DueLabel["tone"], string> = {
  none: "text-muted-foreground",
  overdue: "text-rose-600 dark:text-rose-400 font-bold",
  today: "text-amber-700 dark:text-amber-400 font-bold",
  tomorrow: "text-amber-400",
  later: "text-muted-foreground",
};
