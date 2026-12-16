/** Pure project rules shared by the projects page, the project card and the detail modal. */
import { todayIST } from "../../lib/ist";

export interface ProjectDates {
  status?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

/** "YYYY-MM-DD" part of a stored date or instant string. */
function dayOf(value?: string | null): string {
  return value ? String(value).slice(0, 10) : "";
}

/** Not finished and the due date (a calendar day) is before today in IST. Due today is not overdue. */
export function isProjectOverdue(p: ProjectDates, today: string = todayIST()): boolean {
  const due = dayOf(p.dueDate);
  if (!due) return false;
  if (p.status === "COMPLETED" || p.status === "CANCELLED") return false;
  return due < today;
}

/** Error text when a due date falls before the start date, else null. Blank dates are fine. */
export function validateProjectDates(startDate?: string | null, dueDate?: string | null): string | null {
  const start = dayOf(startDate);
  const due = dayOf(dueDate);
  if (start && due && due < start) return "Due date cannot be before the start date";
  return null;
}

/** Percentage to show on a card: the saved value, or 100 for a completed project, else 0 (never a guess). */
export function projectProgress(p: { status?: string | null; completionPercentage?: number | null }): number {
  const saved = p.completionPercentage;
  if (typeof saved === "number" && Number.isFinite(saved)) return Math.max(0, Math.min(100, Math.round(saved)));
  return p.status === "COMPLETED" ? 100 : 0;
}
