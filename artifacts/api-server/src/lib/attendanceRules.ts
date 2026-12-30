import type { Attendance } from "@workspace/db/schema";
import { computeOvertimeMinutes } from "./payroll-calc";

/**
 * How an attendance day follows from its times. Check-in, check-out, overtime and attendance corrections all use these
 * functions, so a corrected day comes out exactly as if the person had pressed the buttons at those times.
 */
export interface WorkdaySettings {
  workDayStart?: string | null;
  workDayEnd?: string | null;
  gracePeriodMin?: number | null;
  halfDayCutoffTime?: string | null;
}

export function parseAgencyDateTime(dateStr: string, timeStr: string): Date {
  const [hh, mm] = (timeStr || "00:00").split(":").map((v) => (v || "00").padStart(2, "0"));
  return new Date(`${dateStr}T${hh}:${mm}:00+05:30`);
}

/** Late after the grace period; a half day after the half-day cutoff. */
export function checkInOutcome(date: string, checkInAt: Date, settings?: WorkdaySettings | null): { status: "PRESENT" | "HALF_DAY"; isLate: boolean } {
  const start = parseAgencyDateTime(date, settings?.workDayStart || "09:00");
  const graceCutoff = new Date(start.getTime() + (settings?.gracePeriodMin ?? 30) * 60_000);
  const halfDayCutoff = parseAgencyDateTime(date, settings?.halfDayCutoffTime || "12:00");
  if (checkInAt > halfDayCutoff) return { status: "HALF_DAY", isLate: true };
  return { status: "PRESENT", isLate: checkInAt > graceCutoff };
}

/**
 * Overtime minutes of the day: from the end of the standard day (never before the person arrived) to check-out, merged
 * with the manual overtime session, so time that appears in both is counted once.
 */
export function overtimeMinutes(
  row: Pick<Attendance, "date" | "checkInAt" | "checkOutAt" | "overtimeCheckInAt" | "overtimeCheckOutAt">,
  settings?: WorkdaySettings | null,
): number {
  const standardEnd = parseAgencyDateTime(row.date, settings?.workDayEnd || "18:00");
  const workEnd = row.checkInAt && row.checkInAt > standardEnd ? row.checkInAt : standardEnd;
  return computeOvertimeMinutes({
    workEnd,
    checkOutAt: row.checkOutAt,
    sessions: [{ start: row.overtimeCheckInAt, end: row.overtimeCheckOutAt }],
  });
}

/** Overtime is only a claim (PENDING) until a manager approves it; payroll pays approved overtime only. */
export function overtimeClaim(minutes: number) {
  return {
    overtimeMin: minutes,
    overtimeStatus: minutes > 0 ? "PENDING" : null,
    overtimeApprovedMin: null as number | null,
    overtimeApprovedBy: null as string | null,
    overtimeApprovedAt: null as Date | null,
    overtimeReviewNote: null as string | null,
  };
}

/** The break fields at check-out: a break that is still running ends then. */
export function breakAtCheckOut(row: Pick<Attendance, "breakStatus" | "breakStartAt" | "breakEndAt" | "breakDurationMin">, checkOutAt: Date) {
  if (row.breakStatus === "ON_BREAK" && row.breakStartAt) {
    const added = Math.max(1, Math.round((checkOutAt.getTime() - row.breakStartAt.getTime()) / 60_000));
    return { breakDurationMin: (row.breakDurationMin || 0) + added, breakEndAt: checkOutAt, breakStatus: "IDLE" };
  }
  return { breakDurationMin: row.breakDurationMin || 0, breakEndAt: row.breakEndAt, breakStatus: row.breakStatus || "IDLE" };
}
