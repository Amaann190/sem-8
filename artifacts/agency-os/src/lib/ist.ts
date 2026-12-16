/**
 * India Standard Time helpers. The app runs on IST (UTC+05:30, no daylight saving): "today", month keys and
 * form date-times must follow IST, not the browser's zone and not UTC (`new Date().toISOString().slice(0, 10)`
 * is the previous day between 00:00 and 05:30 IST).
 */
export const IST_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET = "+05:30";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const partsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export type ISTParts = { year: string; month: string; day: string; hour: string; minute: string };

/** Calendar parts of an instant, in IST. */
export function istParts(date: Date | string | number = new Date()): ISTParts {
  const d = date instanceof Date ? date : new Date(date);
  const out: Record<string, string> = {};
  for (const p of partsFormatter.formatToParts(d)) out[p.type] = p.value;
  return { year: out.year, month: out.month, day: out.day, hour: out.hour, minute: out.minute };
}

/** "YYYY-MM-DD" of an instant, in IST. */
export function toISTDateString(date: Date | string | number = new Date()): string {
  const p = istParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Today in IST as "YYYY-MM-DD". */
export function todayIST(): string {
  return toISTDateString(new Date());
}

/** "YYYY-MM" of an instant, in IST. */
export function monthKeyIST(date: Date | string | number = new Date()): string {
  const p = istParts(date);
  return `${p.year}-${p.month}`;
}

/** The current month in IST as "YYYY-MM". */
export function currentMonthIST(): string {
  return monthKeyIST(new Date());
}

/** Add whole days to a "YYYY-MM-DD" string (calendar arithmetic, no time zone involved). */
export function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Turn the value of an `<input type="datetime-local">` ("YYYY-MM-DDTHH:mm") into an ISO instant, reading the
 * wall-clock time as IST. Returns "" for an empty or invalid value.
 */
export function istLocalToISO(value: string): string {
  if (!value) return "";
  const withSeconds = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  const d = new Date(`${withSeconds}${IST_OFFSET}`);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Inverse of `istLocalToISO`: an ISO instant to the "YYYY-MM-DDTHH:mm" value of a datetime-local input, in IST. */
export function isoToISTLocal(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = istParts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Milliseconds since the epoch at 00:00 IST of a "YYYY-MM-DD" date. */
export function startOfISTDay(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00${IST_OFFSET}`).getTime();
}

/** Whole days from today (IST) to a "YYYY-MM-DD" date (negative when it is in the past). */
export function daysFromTodayIST(dateStr: string): number {
  return Math.round((startOfISTDay(dateStr) - startOfISTDay(todayIST())) / 86_400_000);
}

export { IST_OFFSET_MS };
