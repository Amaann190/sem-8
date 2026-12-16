/**
 * The one date rule for the task screens.
 *
 * A task's start/due date is a CALENDAR DAY in IST, not an instant:
 *   - "which day is it due" = the IST calendar day of the stored value (`toISTDateString`);
 *   - "due today" / "overdue" compare that day with today's IST day (`todayIST`);
 *   - the date input shows that same IST day, and cards and feeds format that same day;
 *   - a day picked in a form is sent as `YYYY-MM-DDT00:00:00.000Z` (what `new Date("YYYY-MM-DD")` gives and what the
 *     server's UTC-prefix "due today" checks expect); its IST day is the same day, so it round-trips.
 * Instants that carry a time (`requestedAt`, `approvedAt`) are shown in IST with `formatTaskDateTime`.
 */
import { istParts, toISTDateString, todayIST } from "@/lib/ist";
import { isCompletedTask } from "./task-constants";

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The IST calendar day ("YYYY-MM-DD") of a stored date or instant; null when empty or invalid. */
export function taskDay(value?: string | null): string | null {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (DAY_ONLY.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return toISTDateString(d);
}

export function isDueToday(dueDate?: string | null, today: string = todayIST()): boolean {
  return taskDay(dueDate) === today;
}

/** Past its due day and not finished. */
export function isOverdueTask(
  task: { dueDate?: string | null; status?: string | null },
  today: string = todayIST(),
): boolean {
  if (isCompletedTask(task.status)) return false;
  const day = taskDay(task.dueDate);
  return day !== null && day < today;
}

/** "20 Dec" or "20 Dec 2026" for the task's IST day; "" when there is none. */
export function formatTaskDay(value?: string | null, withYear = false): string {
  const day = taskDay(value);
  if (!day) return "";
  const [y, m, d] = day.split("-").map(Number);
  return `${String(d).padStart(2, "0")} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
}

/** "20 Dec 2026, 03:30 pm" for an instant, in IST; "N/A" when empty or invalid. */
export function formatTaskDateTime(value?: string | null, withYear = true): string {
  if (!value) return "N/A";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "N/A";
  const p = istParts(d);
  const hour24 = Number(p.hour);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const suffix = hour24 >= 12 ? "pm" : "am";
  const date = `${p.day} ${MONTHS[Number(p.month) - 1]}${withYear ? ` ${p.year}` : ""}`;
  return `${date}, ${String(hour12).padStart(2, "0")}:${p.minute} ${suffix}`;
}

/** Value for an `<input type="date">`: the task's IST day, "" when none. */
export function dayInputValue(value?: string | null): string {
  return taskDay(value) ?? "";
}

/** What to send for a day picked in a date input; null for an empty or malformed value. */
export function dayInputToISO(day?: string | null): string | null {
  const s = (day ?? "").trim();
  return DAY_ONLY.test(s) ? `${s}T00:00:00.000Z` : null;
}

/**
 * The value to put in an update for a date field, or `undefined` when the day did not change (so the field is
 * left out of the request and the server sees no deadline change). `null` means "cleared".
 */
export function dateFieldPatch(original: string | null | undefined, inputDay: string | null | undefined): string | null | undefined {
  const before = taskDay(original);
  const after = (inputDay ?? "").trim() || null;
  if (before === after) return undefined;
  if (after === null) return null;
  return dayInputToISO(after) ?? undefined;
}
