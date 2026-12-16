import { addDaysToDateString, IST_TIME_ZONE, istParts, toISTDateString } from "@/lib/ist";
import { computePeriodRange } from "@/components/reports/report-period";

/** "Good morning" / "Good afternoon" / "Good evening" by the hour in IST. */
export function greetingIST(now: Date = new Date()): string {
  const hour = Number(istParts(now).hour);
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** "Wednesday, 16 Dec 2026" for the current IST day. */
export function todayLabelIST(now: Date = new Date()): string {
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-GB", {
    timeZone: IST_TIME_ZONE,
    weekday: "long",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).formatToParts(now)) {
    parts[p.type] = p.value;
  }
  return `${parts.weekday}, ${parts.day} ${parts.month} ${parts.year}`;
}

/** The Monday..Sunday week containing today (IST) as "YYYY-MM-DD" strings, and the months it touches. */
export function currentWeekIST(now: Date = new Date()): { days: string[]; startMonth: string; endMonth: string } {
  const { startDate, endDate } = computePeriodRange("Weekly", toISTDateString(now));
  const days = Array.from({ length: 7 }, (_, i) => addDaysToDateString(startDate, i));
  return { days, startMonth: startDate.slice(0, 7), endMonth: endDate.slice(0, 7) };
}

/** Short weekday ("Mon") and day of month for a "YYYY-MM-DD" string. */
export function dayParts(day: string): { weekday: string; dayOfMonth: number } {
  const [y, m, d] = day.split("-").map(Number);
  return {
    weekday: new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
    dayOfMonth: d,
  };
}
