import { addDaysToDateString, todayIST } from "@/lib/ist";

export const REPORT_PERIODS = ["Monthly", "Weekly", "Daily"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export type DateRange = { startDate: string; endDate: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateString(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The date window a report period covers around a reference day (calendar arithmetic, no time zone):
 * Daily = that day, Weekly = Monday..Sunday containing it, Monthly = first..last day of its month.
 * An unknown period behaves like Daily. `reference` defaults to today in IST.
 */
export function computePeriodRange(period: string, reference?: string | null): DateRange {
  const ref = reference && isDateString(reference) ? reference : todayIST();
  const [y, m, d] = ref.split("-").map(Number);
  if (period === "Monthly") {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { startDate: `${y}-${pad(m)}-01`, endDate: `${y}-${pad(m)}-${pad(last)}` };
  }
  if (period === "Weekly") {
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
    const sinceMonday = (dow + 6) % 7;
    const start = addDaysToDateString(ref, -sinceMonday);
    return { startDate: start, endDate: addDaysToDateString(start, 6) };
  }
  return { startDate: ref, endDate: ref };
}

function formatUTC(dateStr: string, options: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

/** Default title for a report, e.g. "Work Report - December 2026". */
export function reportTitleFor(period: string, startDate?: string | null): string {
  const start = startDate && isDateString(startDate) ? startDate : todayIST();
  if (period === "Weekly") return `Work Report - Week of ${formatUTC(start, { day: "numeric", month: "short", year: "numeric" })}`;
  if (period === "Daily") return `Work Report - ${formatUTC(start, { day: "numeric", month: "short", year: "numeric" })}`;
  return `Work Report - ${formatUTC(start, { month: "long", year: "numeric" })}`;
}

/** `null` when the range is usable, otherwise a message for the user. */
export function validateDateRange(startDate: string, endDate: string): string | null {
  if (!isDateString(startDate) || !isDateString(endDate)) return "Choose a start date and an end date.";
  if (startDate > endDate) return "The start date must be on or before the end date.";
  return null;
}

/** Hours rounded to 2 decimals so sums such as 1.1 + 2.2 show as 3.3. */
export function roundHours(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function sumHours(values: ReadonlyArray<unknown>): number {
  return roundHours(values.reduce<number>((acc, v) => acc + (Number(v) || 0), 0));
}

/** Keep a percentage inside 0..100. */
export function clampPercent(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

/** Hours input: never negative, 2 decimals. */
export function clampHours(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return roundHours(n);
}
