/**
 * Payroll calculation: pure functions, no database access, no clock.
 *
 * Rules (product-owner approved 2026-12-16, see .claude/plans/decisions.md "Payroll and GST rules"):
 *  - Working days of a month = dates whose weekday is in the configured weekly working days
 *    (agency_settings.working_days, 0 = Sunday) and that are not holidays.
 *  - Per-day rate = monthly salary / pay-divisor days, where pay-divisor days = working days + PAID
 *    holidays that fall on a configured weekday (owner decision 2026-12-16: paid holidays are paid days, so
 *    they stay in the divisor; an unpaid holiday is treated like a weekly off: not in the divisor, not deducted).
 *  - A working day with no attendance row and no approved leave = absent = 1 day of loss of pay (LOP).
 *    A HALF_DAY row = 0.5 day LOP. An approved UNPAID leave day = 1 day LOP. Approved paid leave and
 *    holidays / weekly offs are never deducted. Present days are not deducted.
 *  - Overtime is paid only when approved (status APPROVED), capped at 4 h per day, at
 *    1.5 x hourly rate, hourly rate = monthly salary / (pay-divisor days x 8).
 *  - gross = monthly salary + overtime pay; net = max(0, gross - LOP amount).
 */

import { round2 as moneyRound2 } from "@workspace/money";

export const PAYROLL_RULES = {
  maxOvertimeHoursPerDay: 4,
  overtimeMultiplier: 1.5,
  standardHoursPerDay: 8,
} as const;

export const DEFAULT_WEEKLY_WORKING_DAYS: readonly number[] = [1, 2, 3, 4, 5];

const MS_PER_DAY = 86_400_000;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// One rounding rule everywhere: half away from zero on the decimal text (@workspace/money), the same as invoices.
export const round2 = moneyRound2;

export interface MonthInfo {
  month: string;
  year: number;
  /** 1-12 */
  monthNumber: number;
  daysInMonth: number;
  startDate: string;
  endDate: string;
}

/** Parses "YYYY-MM". Returns null when the value is not a valid month (year 2000-2100). */
export function parseMonth(value: unknown): MonthInfo | null {
  if (typeof value !== "string") return null;
  const m = MONTH_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const monthNumber = Number(m[2]);
  if (year < 2000 || year > 2100) return null;
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return {
    month: value,
    year,
    monthNumber,
    daysInMonth,
    startDate: `${value}-01`,
    endDate: `${value}-${String(daysInMonth).padStart(2, "0")}`,
  };
}

export function isValidMonth(value: unknown): value is string {
  return parseMonth(value) !== null;
}

/** True only for a real calendar date written YYYY-MM-DD (rejects 2026-02-31). */
export function isValidDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** 0 = Sunday ... 6 = Saturday, for a YYYY-MM-DD calendar date (no time zone involved). */
export function weekdayOf(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Inclusive list of YYYY-MM-DD dates. Returns [] if either date is invalid or start > end. */
export function listDates(startDate: string, endDate: string, maxDays = 3700): string[] {
  if (!isValidDateString(startDate) || !isValidDateString(endDate) || startDate > endDate) return [];
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  const out: string[] = [];
  for (let t = startMs; t <= endMs && out.length < maxDays; t += MS_PER_DAY) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Number of calendar days between two dates, inclusive (0 if invalid). */
export function inclusiveDayCount(startDate: string, endDate: string): number {
  if (!isValidDateString(startDate) || !isValidDateString(endDate) || startDate > endDate) return 0;
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / MS_PER_DAY) + 1;
}

/** Parses agency_settings.working_days ("1,2,3,4,5"). Falls back to Mon-Fri when empty or invalid. */
export function parseWeeklyWorkingDays(csv: string | null | undefined): number[] {
  const days = String(csv ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  const unique = Array.from(new Set(days)).sort((a, b) => a - b);
  return unique.length > 0 ? unique : [...DEFAULT_WEEKLY_WORKING_DAYS];
}

/** Working dates inside [startDate, endDate]: configured weekday and not a holiday. */
export function workingDatesInRange(
  startDate: string,
  endDate: string,
  weeklyWorkingDays: readonly number[],
  holidayDates: Iterable<string>,
): string[] {
  const holidays = holidayDates instanceof Set ? (holidayDates as Set<string>) : new Set(holidayDates);
  const weekly = new Set(weeklyWorkingDays);
  return listDates(startDate, endDate).filter((d) => weekly.has(weekdayOf(d)) && !holidays.has(d));
}

/** Working dates of a month. Throws on an invalid month. */
export function getWorkingDates(
  month: string,
  weeklyWorkingDays: readonly number[],
  holidayDates: Iterable<string>,
): string[] {
  const info = parseMonth(month);
  if (!info) throw new Error(`Invalid month: ${String(month)}`);
  return workingDatesInRange(info.startDate, info.endDate, weeklyWorkingDays, holidayDates);
}

/**
 * Overtime minutes for one day, counted ONCE: the union of the automatic window (end of the standard
 * day until check-out) and any manual overtime sessions, each clipped so it cannot start before the
 * standard day ended. Overlapping time is never counted twice.
 */
export function computeOvertimeMinutes(opts: {
  workEnd: Date;
  checkOutAt?: Date | null;
  sessions?: Array<{ start?: Date | null; end?: Date | null }>;
}): number {
  const floor = opts.workEnd.getTime();
  const intervals: Array<[number, number]> = [];
  const add = (start?: Date | null, end?: Date | null) => {
    if (!start || !end) return;
    const s = Math.max(start.getTime(), floor);
    const e = end.getTime();
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) intervals.push([s, e]);
  };
  add(opts.workEnd, opts.checkOutAt);
  for (const s of opts.sessions ?? []) add(s.start, s.end);
  if (intervals.length === 0) return 0;
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curS, curE] = intervals[0];
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i];
    if (s <= curE) {
      curE = Math.max(curE, e);
    } else {
      total += curE - curS;
      curS = s;
      curE = e;
    }
  }
  total += curE - curS;
  return Math.floor(total / 60_000);
}

export interface CalcAttendanceRow {
  /** YYYY-MM-DD */
  date: string;
  status?: string | null;
  overtimeMin?: number | null;
  /** PENDING | APPROVED | REJECTED | null */
  overtimeStatus?: string | null;
  overtimeApprovedMin?: number | null;
}

export interface CalcLeave {
  type: string;
  startDate: string;
  endDate: string;
  /** When present, only APPROVED leave is used. */
  status?: string | null;
}

export interface PayrollCalcInput {
  month: string;
  monthlySalary: number;
  weeklyWorkingDays: readonly number[];
  /** Every holiday in the month (paid and unpaid): never judged, never deducted. */
  holidayDates: Iterable<string>;
  /** The subset of holidayDates marked not paid. They are left out of the pay divisor. */
  unpaidHolidayDates?: Iterable<string>;
  attendance: readonly CalcAttendanceRow[];
  leaves: readonly CalcLeave[];
  /**
   * Last date (YYYY-MM-DD) that has been fully lived. Working days after it with no attendance row and no
   * approved leave are not judged (no LOP yet).
   * Leave undefined/null for a finished month.
   */
  evaluateThrough?: string | null;
}

export interface OvertimeDayDetail {
  date: string;
  overtimeMin: number;
  approvedMin: number;
  paidMin: number;
}

export interface PayrollCalcResult {
  month: string;
  monthlySalary: number;
  totalDaysInMonth: number;
  /** Days judged for attendance: configured weekdays that are not holidays. */
  workingDays: number;
  /** Days the salary is divided by: workingDays + paid holidays on configured weekdays. */
  payDivisorDays: number;
  presentDays: number;
  halfDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  /** absent + unpaid leave + 0.5 x half days */
  lopDays: number;
  perDayRate: number;
  hourlyRate: number;
  lopAmount: number;
  /** Approved overtime hours actually paid (after the per-day cap). */
  overtimeHours: number;
  overtimePay: number;
  /** Overtime still waiting for approval (informational, not paid). */
  pendingOvertimeHours: number;
  gross: number;
  net: number;
  /** Working days after evaluateThrough that were not judged yet. */
  unevaluatedDays: number;
  detail: {
    weeklyWorkingDays: number[];
    holidayDates: string[];
    absentDates: string[];
    halfDayDates: string[];
    paidLeaveDates: string[];
    unpaidLeaveDates: string[];
    overtime: OvertimeDayDetail[];
    evaluateThrough: string | null;
    /** The overtime hourly rate the pay was computed from (the top-level hourlyRate is rounded to paise). */
    hourlyRateExact: number;
    rules: {
      maxOvertimeHoursPerDay: number;
      overtimeMultiplier: number;
      standardHoursPerDay: number;
    };
  };
}

export function calculatePayroll(input: PayrollCalcInput): PayrollCalcResult {
  const info = parseMonth(input.month);
  if (!info) throw new Error(`Invalid month: ${String(input.month)}`);

  const salary = Number.isFinite(Number(input.monthlySalary)) && Number(input.monthlySalary) > 0
    ? Number(input.monthlySalary)
    : 0;
  const weekly = Array.from(new Set(input.weeklyWorkingDays));
  const holidaySet = new Set(input.holidayDates);
  const workingDates = workingDatesInRange(info.startDate, info.endDate, weekly, holidaySet);
  const workingSet = new Set(workingDates);
  const workingDays = workingDates.length;
  const unpaidHolidaySet = new Set(input.unpaidHolidayDates ?? []);
  const weeklySet = new Set(weekly);
  const paidHolidaysOnWorkdays = [...holidaySet].filter(
    (d) => d >= info.startDate && d <= info.endDate && !unpaidHolidaySet.has(d) && isValidDateString(d) && weeklySet.has(weekdayOf(d)),
  ).length;
  const payDivisorDays = workingDays + paidHolidaysOnWorkdays;

  const attByDate = new Map<string, CalcAttendanceRow>();
  for (const row of input.attendance) {
    if (row && typeof row.date === "string" && row.date >= info.startDate && row.date <= info.endDate) {
      attByDate.set(row.date, row);
    }
  }

  // Approved leave type per working date. A paid type wins over UNPAID if two ranges ever overlap.
  const leaveByDate = new Map<string, string>();
  for (const leave of input.leaves) {
    if (leave.status != null && String(leave.status).toUpperCase() !== "APPROVED") continue;
    const from = leave.startDate > info.startDate ? leave.startDate : info.startDate;
    const to = leave.endDate < info.endDate ? leave.endDate : info.endDate;
    if (from > to) continue;
    const type = String(leave.type || "").toUpperCase();
    for (const d of listDates(from, to, 40)) {
      if (!workingSet.has(d)) continue;
      const prev = leaveByDate.get(d);
      if (prev === undefined || (prev === "UNPAID" && type !== "UNPAID")) leaveByDate.set(d, type);
    }
  }

  const through = input.evaluateThrough || null;
  let presentDays = 0;
  let halfDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let absentDays = 0;
  let unevaluatedDays = 0;
  const absentDates: string[] = [];
  const halfDayDates: string[] = [];
  const paidLeaveDates: string[] = [];
  const unpaidLeaveDates: string[] = [];

  for (const d of workingDates) {
    const row = attByDate.get(d);
    const status = String(row?.status ?? "").toUpperCase();
    const leaveType = leaveByDate.get(d);
    // A day that has not been lived yet is only judged when there is explicit data for it (an attendance
    // row, or an approved leave); a missing row there is not an absence yet.
    if (through && d > through && !row && leaveType === undefined) {
      unevaluatedDays++;
      continue;
    }
    if (status === "PRESENT") {
      presentDays++;
    } else if (status === "HALF_DAY") {
      halfDays++;
      halfDayDates.push(d);
    } else if (leaveType !== undefined) {
      if (leaveType === "UNPAID") {
        unpaidLeaveDays++;
        unpaidLeaveDates.push(d);
      } else {
        paidLeaveDays++;
        paidLeaveDates.push(d);
      }
    } else if (status === "ON_LEAVE" || status === "LEAVE") {
      // Legacy rows with no covering approved leave request: treated as paid leave.
      paidLeaveDays++;
      paidLeaveDates.push(d);
    } else {
      // ABSENT, or no attendance row at all.
      absentDays++;
      absentDates.push(d);
    }
  }

  const lopDays = absentDays + unpaidLeaveDays + halfDays * 0.5;
  const perDay = payDivisorDays > 0 ? salary / payDivisorDays : 0;
  const hourly = payDivisorDays > 0 ? salary / (payDivisorDays * PAYROLL_RULES.standardHoursPerDay) : 0;
  const lopAmount = Math.min(round2(lopDays * perDay), round2(salary));

  const capMin = PAYROLL_RULES.maxOvertimeHoursPerDay * 60;
  let paidMinTotal = 0;
  let pendingMinTotal = 0;
  const overtime: OvertimeDayDetail[] = [];
  for (const row of attByDate.values()) {
    const claimed = Math.max(0, Math.floor(Number(row.overtimeMin) || 0));
    if (claimed === 0) continue;
    const st = String(row.overtimeStatus ?? "").toUpperCase();
    if (st === "APPROVED") {
      const approved = row.overtimeApprovedMin == null ? claimed : Math.max(0, Math.floor(Number(row.overtimeApprovedMin) || 0));
      const paid = Math.min(approved, claimed, capMin);
      paidMinTotal += paid;
      overtime.push({ date: row.date, overtimeMin: claimed, approvedMin: approved, paidMin: paid });
    } else if (st === "PENDING") {
      pendingMinTotal += Math.min(claimed, capMin);
    }
  }
  overtime.sort((a, b) => a.date.localeCompare(b.date));

  const overtimeHours = round2(paidMinTotal / 60);
  const overtimePay = round2((paidMinTotal / 60) * hourly * PAYROLL_RULES.overtimeMultiplier);
  const gross = round2(salary + overtimePay);
  const net = Math.max(0, round2(gross - lopAmount));

  return {
    month: info.month,
    monthlySalary: round2(salary),
    totalDaysInMonth: info.daysInMonth,
    workingDays,
    payDivisorDays,
    presentDays,
    halfDays,
    paidLeaveDays,
    unpaidLeaveDays,
    absentDays,
    lopDays,
    perDayRate: round2(perDay),
    hourlyRate: round2(hourly),
    lopAmount,
    overtimeHours,
    overtimePay,
    pendingOvertimeHours: round2(pendingMinTotal / 60),
    gross,
    net,
    unevaluatedDays,
    detail: {
      weeklyWorkingDays: [...weekly].sort((a, b) => a - b),
      holidayDates: [...holidaySet].filter((d) => d >= info.startDate && d <= info.endDate).sort(),
      absentDates,
      halfDayDates,
      paidLeaveDates,
      unpaidLeaveDates,
      overtime,
      evaluateThrough: through,
      // The overtime rate the pay was really computed from (hourlyRate above is shown rounded to paise).
      hourlyRateExact: Math.round(hourly * 10000) / 10000,
      rules: { ...PAYROLL_RULES },
    },
  };
}

/**
 * Notes printed on payslips and returned by the payroll APIs (user decision 2026-12-17, B-28): the app pays
 * gross - loss of pay + approved overtime and does not compute statutory deductions.
 */
export const PAYROLL_NOTES: readonly string[] = ["Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app."];
