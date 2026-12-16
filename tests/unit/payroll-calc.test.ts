import { describe, expect, it } from "vitest";
import {
  calculatePayroll,
  computeOvertimeMinutes,
  getWorkingDates,
  inclusiveDayCount,
  isValidDateString,
  isValidMonth,
  listDates,
  parseMonth,
  parseWeeklyWorkingDays,
  round2,
  weekdayOf,
  workingDatesInRange,
  type CalcAttendanceRow,
  type PayrollCalcInput,
} from "../../artifacts/api-server/src/lib/payroll-calc";

// March 2026: 1st is a Sunday. Mon-Fri working days = 22 (Mar 2-6, 9-13, 16-20, 23-27, 30-31).
const MONTH = "2026-03";
const WEEKLY = [1, 2, 3, 4, 5];
const SALARY = 44000; // 22 working days -> 2000 per day, 250 per hour, overtime 375 per hour

const weekdays = getWorkingDates(MONTH, WEEKLY, []);

function present(dates: string[], extra: Partial<CalcAttendanceRow> = {}): CalcAttendanceRow[] {
  return dates.map((date) => ({ date, status: "PRESENT", ...extra }));
}

function calc(over: Partial<PayrollCalcInput> = {}) {
  return calculatePayroll({
    month: MONTH,
    monthlySalary: SALARY,
    weeklyWorkingDays: WEEKLY,
    holidayDates: [],
    attendance: present(weekdays),
    leaves: [],
    ...over,
  });
}

describe("calendar helpers", () => {
  it("validates months strictly", () => {
    expect(isValidMonth("2026-03")).toBe(true);
    for (const bad of ["2026-3", "2026-13", "2026-00", "26-03", "2026-03-01", "", "abcd-ef", undefined, null, 202603, "1999-12"]) {
      expect(isValidMonth(bad as any), String(bad)).toBe(false);
    }
    expect(parseMonth("2026-02")).toMatchObject({ daysInMonth: 28, startDate: "2026-02-01", endDate: "2026-02-28" });
    expect(parseMonth("2028-02")?.daysInMonth).toBe(29);
  });

  it("validates real calendar dates", () => {
    expect(isValidDateString("2026-02-28")).toBe(true);
    expect(isValidDateString("2026-02-31")).toBe(false);
    expect(isValidDateString("2026-13-01")).toBe(false);
    expect(isValidDateString("9999-12-31")).toBe(true);
    expect(isValidDateString("2026-2-3")).toBe(false);
  });

  it("computes weekdays without time zones", () => {
    expect(weekdayOf("2026-03-01")).toBe(0); // Sunday
    expect(weekdayOf("2026-03-02")).toBe(1);
    expect(weekdayOf("2026-03-07")).toBe(6);
  });

  it("lists inclusive date ranges and counts them", () => {
    expect(listDates("2026-03-01", "2026-03-03")).toEqual(["2026-03-01", "2026-03-02", "2026-03-03"]);
    expect(listDates("2026-03-03", "2026-03-01")).toEqual([]);
    expect(inclusiveDayCount("2026-03-01", "2026-03-31")).toBe(31);
    expect(inclusiveDayCount("2026-03-05", "2026-03-01")).toBe(0);
  });

  it("parses the configured weekly working days with a Mon-Fri fallback", () => {
    expect(parseWeeklyWorkingDays("1,2,3,4,5,6")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parseWeeklyWorkingDays(" 6, 1 ,1")).toEqual([1, 6]);
    expect(parseWeeklyWorkingDays("")).toEqual([1, 2, 3, 4, 5]);
    expect(parseWeeklyWorkingDays("x,9,-1")).toEqual([1, 2, 3, 4, 5]);
    expect(parseWeeklyWorkingDays(null)).toEqual([1, 2, 3, 4, 5]);
  });

  it("counts working days from the configured weekdays and holidays", () => {
    expect(weekdays).toHaveLength(22);
    expect(getWorkingDates(MONTH, [1, 2, 3, 4, 5, 6], [])).toHaveLength(26);
    expect(getWorkingDates(MONTH, WEEKLY, ["2026-03-04"])).toHaveLength(21);
    // A holiday on a weekly off changes nothing.
    expect(getWorkingDates(MONTH, WEEKLY, ["2026-03-07"])).toHaveLength(22);
    expect(workingDatesInRange("2026-03-06", "2026-03-09", WEEKLY, [])).toEqual(["2026-03-06", "2026-03-09"]);
  });

  it("rounds money to 2 decimals", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2000 / 3)).toBe(666.67);
    expect(round2(NaN)).toBe(0);
  });
});

describe("calculatePayroll: loss of pay", () => {
  it("a fully present month pays the full salary", () => {
    const r = calc();
    expect(r).toMatchObject({ workingDays: 22, presentDays: 22, absentDays: 0, lopDays: 0, lopAmount: 0, gross: SALARY, net: SALARY, perDayRate: 2000, hourlyRate: 250 });
  });

  it("a working day with no attendance row and no leave is 1 day LOP", () => {
    const r = calc({ attendance: present(weekdays.slice(1)) }); // first working day missing
    expect(r.absentDays).toBe(1);
    expect(r.lopDays).toBe(1);
    expect(r.lopAmount).toBe(2000);
    expect(r.net).toBe(42000);
    expect(r.detail.absentDates).toEqual([weekdays[0]]);
  });

  it("an explicit ABSENT row is also 1 day LOP (same as no row)", () => {
    const rows = present(weekdays.slice(1));
    rows.push({ date: weekdays[0], status: "ABSENT" });
    const r = calc({ attendance: rows });
    expect(r.absentDays).toBe(1);
    expect(r.net).toBe(42000);
  });

  it("a month with no attendance at all loses every working day", () => {
    const r = calc({ attendance: [] });
    expect(r.absentDays).toBe(22);
    expect(r.lopDays).toBe(22);
    expect(r.lopAmount).toBe(SALARY);
    expect(r.net).toBe(0);
  });

  it("a half day is 0.5 day LOP", () => {
    const rows = present(weekdays.slice(1));
    rows.push({ date: weekdays[0], status: "HALF_DAY" });
    const r = calc({ attendance: rows });
    expect(r.halfDays).toBe(1);
    expect(r.presentDays).toBe(21);
    expect(r.absentDays).toBe(0);
    expect(r.lopDays).toBe(0.5);
    expect(r.lopAmount).toBe(1000);
    expect(r.net).toBe(43000);
  });

  it("approved UNPAID leave is LOP", () => {
    // Mon 2 - Wed 4 March = 3 working days
    const rows = present(weekdays.slice(3));
    const r = calc({ attendance: rows, leaves: [{ type: "UNPAID", startDate: "2026-03-02", endDate: "2026-03-04", status: "APPROVED" }] });
    expect(r.unpaidLeaveDays).toBe(3);
    expect(r.paidLeaveDays).toBe(0);
    expect(r.absentDays).toBe(0);
    expect(r.lopDays).toBe(3);
    expect(r.lopAmount).toBe(6000);
    expect(r.net).toBe(38000);
  });

  it("approved paid leave (casual, sick, earned) is not deducted", () => {
    for (const type of ["CASUAL", "SICK", "EARNED"]) {
      const rows = present(weekdays.slice(3));
      const r = calc({ attendance: rows, leaves: [{ type, startDate: "2026-03-02", endDate: "2026-03-04", status: "APPROVED" }] });
      expect(r.paidLeaveDays, type).toBe(3);
      expect(r.lopDays, type).toBe(0);
      expect(r.net, type).toBe(SALARY);
    }
  });

  it("an attendance row marked ON_LEAVE for an UNPAID leave still counts as LOP (leave type decides)", () => {
    const rows: CalcAttendanceRow[] = [
      ...present(weekdays.slice(2)),
      { date: weekdays[0], status: "ON_LEAVE" },
      { date: weekdays[1], status: "ON_LEAVE" },
    ];
    const r = calc({ attendance: rows, leaves: [{ type: "UNPAID", startDate: weekdays[0], endDate: weekdays[1], status: "APPROVED" }] });
    expect(r.unpaidLeaveDays).toBe(2);
    expect(r.paidLeaveDays).toBe(0);
    expect(r.net).toBe(SALARY - 4000);
  });

  it("a legacy ON_LEAVE row with no covering leave request is treated as paid leave", () => {
    const rows: CalcAttendanceRow[] = [...present(weekdays.slice(1)), { date: weekdays[0], status: "ON_LEAVE" }];
    const r = calc({ attendance: rows });
    expect(r.paidLeaveDays).toBe(1);
    expect(r.lopDays).toBe(0);
  });

  it("only APPROVED leave counts; pending and rejected leave do not cover an absence", () => {
    const rows = present(weekdays.slice(1));
    for (const status of ["PENDING", "REJECTED"]) {
      const r = calc({ attendance: rows, leaves: [{ type: "CASUAL", startDate: weekdays[0], endDate: weekdays[0], status }] });
      expect(r.absentDays, status).toBe(1);
      expect(r.paidLeaveDays, status).toBe(0);
    }
  });

  it("leave days that fall on weekly offs or holidays are not counted", () => {
    // Fri 6 March - Mon 9 March: Sat/Sun are weekly offs -> 2 leave days; with 9 March a holiday -> 1
    const base = present(weekdays.filter((d) => d !== "2026-03-06" && d !== "2026-03-09"));
    const r = calc({ attendance: base, leaves: [{ type: "CASUAL", startDate: "2026-03-06", endDate: "2026-03-09", status: "APPROVED" }] });
    expect(r.paidLeaveDays).toBe(2);
    const withHoliday = calc({
      holidayDates: ["2026-03-09"],
      attendance: present(weekdays.filter((d) => d !== "2026-03-06" && d !== "2026-03-09")),
      leaves: [{ type: "CASUAL", startDate: "2026-03-06", endDate: "2026-03-09", status: "APPROVED" }],
    });
    expect(withHoliday.paidLeaveDays).toBe(1);
    expect(withHoliday.workingDays).toBe(21);
    expect(withHoliday.absentDays).toBe(0);
  });

  it("a leave range that starts before the month only counts the days inside it", () => {
    const r = calc({
      attendance: present(weekdays.filter((d) => d > "2026-03-03")),
      leaves: [{ type: "CASUAL", startDate: "2026-02-20", endDate: "2026-03-03", status: "APPROVED" }],
    });
    expect(r.paidLeaveDays).toBe(2); // Mar 2 and 3
    expect(r.absentDays).toBe(0);
  });

  it("a day the employee actually worked beats an approved leave on the same day", () => {
    const r = calc({ leaves: [{ type: "UNPAID", startDate: weekdays[0], endDate: weekdays[2], status: "APPROVED" }] });
    expect(r.presentDays).toBe(22);
    expect(r.unpaidLeaveDays).toBe(0);
    expect(r.net).toBe(SALARY);
  });

  it("a paid holiday is not deducted and stays in the pay divisor", () => {
    const holiday = "2026-03-04";
    const r = calc({ holidayDates: [holiday], attendance: present(weekdays.filter((d) => d !== holiday)) });
    expect(r.workingDays).toBe(21);
    expect(r.payDivisorDays).toBe(22);
    expect(r.absentDays).toBe(0);
    expect(r.net).toBe(SALARY);
    expect(r.perDayRate).toBe(round2(SALARY / 22));
    expect(r.detail.holidayDates).toEqual([holiday]);
  });

  it("an unpaid holiday is not deducted and is left out of the pay divisor", () => {
    const holiday = "2026-03-04";
    const r = calc({ holidayDates: [holiday], unpaidHolidayDates: [holiday], attendance: present(weekdays.filter((d) => d !== holiday)) });
    expect(r.workingDays).toBe(21);
    expect(r.payDivisorDays).toBe(21);
    expect(r.absentDays).toBe(0);
    expect(r.net).toBe(SALARY);
    expect(r.perDayRate).toBe(round2(SALARY / 21));
  });

  it("a paid holiday on a weekly off does not change the divisor", () => {
    const r = calc({ holidayDates: ["2026-03-08"] }); // Sunday
    expect(r.payDivisorDays).toBe(r.workingDays);
  });

  it("loss of pay in a holiday month uses the paid-holiday divisor", () => {
    const holiday = "2026-03-04";
    const absent = weekdays.find((d) => d !== holiday)!;
    const r = calc({ holidayDates: [holiday], attendance: present(weekdays.filter((d) => d !== holiday && d !== absent)) });
    expect(r.absentDays).toBe(1);
    expect(r.lopAmount).toBe(round2(SALARY / 22));
  });

  it("weekly offs are not deducted (attendance on a weekend is ignored for day counts)", () => {
    const r = calc({ attendance: [...present(weekdays), { date: "2026-03-07", status: "PRESENT" }, { date: "2026-03-08", status: "ABSENT" }] });
    expect(r.presentDays).toBe(22);
    expect(r.absentDays).toBe(0);
  });

  it("uses the configured working days: a Mon-Sat week has 26 and a different rate", () => {
    const sat = getWorkingDates(MONTH, [1, 2, 3, 4, 5, 6], []);
    const r = calc({ weeklyWorkingDays: [1, 2, 3, 4, 5, 6], attendance: present(sat.slice(1)) });
    expect(r.workingDays).toBe(26);
    expect(r.perDayRate).toBe(round2(SALARY / 26));
    expect(r.lopAmount).toBe(round2(SALARY / 26));
  });

  it("loss of pay can never exceed the salary and net is never negative", () => {
    const r = calc({ monthlySalary: 1000, attendance: [], leaves: [{ type: "UNPAID", startDate: "2026-03-01", endDate: "2026-03-31", status: "APPROVED" }] });
    expect(r.lopAmount).toBeLessThanOrEqual(1000);
    expect(r.net).toBe(0);
  });

  it("a zero salary produces zeros without NaN", () => {
    const r = calc({ monthlySalary: 0, attendance: [] });
    expect(r.gross).toBe(0);
    expect(r.net).toBe(0);
    expect(Number.isNaN(r.perDayRate)).toBe(false);
  });

  it("a month with no working days has no LOP and no division by zero", () => {
    const r = calc({ weeklyWorkingDays: [], holidayDates: [], attendance: [] });
    // empty weekly set is passed straight through (parseWeeklyWorkingDays supplies the default upstream)
    expect(r.workingDays).toBe(0);
    expect(r.lopDays).toBe(0);
    expect(r.perDayRate).toBe(0);
    expect(r.net).toBe(SALARY);
  });

  it("rejects an invalid month", () => {
    expect(() => calc({ month: "2026-13" })).toThrow();
  });

  it("after evaluateThrough only explicit data counts: approved leave and attendance rows, not missing rows", () => {
    const r = calc({
      attendance: [{ date: "2026-03-09", status: "PRESENT" }],
      leaves: [{ type: "UNPAID", startDate: "2026-03-10", endDate: "2026-03-10", status: "APPROVED" }],
      evaluateThrough: "2026-03-06",
    });
    expect(r.absentDays).toBe(5); // Mar 2-6 judged
    expect(r.presentDays).toBe(1);
    expect(r.unpaidLeaveDays).toBe(1);
    expect(r.unevaluatedDays).toBe(15);
  });

  it("does not judge days after evaluateThrough (month in progress)", () => {
    const r = calc({ attendance: [], evaluateThrough: "2026-03-06" });
    expect(r.absentDays).toBe(5); // Mar 2-6
    expect(r.unevaluatedDays).toBe(17);
    expect(r.lopAmount).toBe(10000);
  });
});

describe("calculatePayroll: overtime", () => {
  const day = weekdays[0];
  const withOt = (ot: Partial<CalcAttendanceRow>) => present(weekdays).map((r) => (r.date === day ? { ...r, ...ot } : r));

  it("unapproved overtime is not paid (PENDING, REJECTED or no status)", () => {
    for (const overtimeStatus of ["PENDING", "REJECTED", null, undefined]) {
      const r = calc({ attendance: withOt({ overtimeMin: 120, overtimeStatus }) });
      expect(r.overtimeHours, String(overtimeStatus)).toBe(0);
      expect(r.overtimePay, String(overtimeStatus)).toBe(0);
      expect(r.net, String(overtimeStatus)).toBe(SALARY);
    }
    expect(calc({ attendance: withOt({ overtimeMin: 120, overtimeStatus: "PENDING" }) }).pendingOvertimeHours).toBe(2);
  });

  it("approved overtime pays 1.5 x (salary / (working days x 8)) per hour", () => {
    const r = calc({ attendance: withOt({ overtimeMin: 120, overtimeStatus: "APPROVED" }) });
    expect(r.overtimeHours).toBe(2);
    expect(r.hourlyRate).toBe(250);
    expect(r.overtimePay).toBe(750); // 2h x 250 x 1.5
    expect(r.gross).toBe(SALARY + 750);
    expect(r.net).toBe(SALARY + 750);
  });

  it("caps overtime at 4 hours per day", () => {
    const r = calc({ attendance: withOt({ overtimeMin: 6 * 60, overtimeStatus: "APPROVED" }) });
    expect(r.overtimeHours).toBe(4);
    expect(r.overtimePay).toBe(1500); // 4h x 375
    expect(r.detail.overtime[0]).toMatchObject({ overtimeMin: 360, paidMin: 240 });
  });

  it("the cap applies per day, not per month", () => {
    const rows = present(weekdays).map((r, i) => (i < 3 ? { ...r, overtimeMin: 300, overtimeStatus: "APPROVED" } : r));
    const r = calc({ attendance: rows });
    expect(r.overtimeHours).toBe(12); // 3 days x 4h
    expect(r.overtimePay).toBe(4500);
  });

  it("an approver may approve fewer minutes than claimed", () => {
    const r = calc({ attendance: withOt({ overtimeMin: 180, overtimeStatus: "APPROVED", overtimeApprovedMin: 60 }) });
    expect(r.overtimeHours).toBe(1);
    expect(r.overtimePay).toBe(375);
  });

  it("approved minutes can never exceed what was claimed", () => {
    const r = calc({ attendance: withOt({ overtimeMin: 60, overtimeStatus: "APPROVED", overtimeApprovedMin: 600 }) });
    expect(r.overtimeHours).toBe(1);
  });

  it("net = salary + overtime pay - LOP", () => {
    const rows = present(weekdays.slice(1)).map((r, i) => (i === 0 ? { ...r, overtimeMin: 60, overtimeStatus: "APPROVED" } : r));
    const r = calc({ attendance: rows }); // 1 absent day
    expect(r.gross).toBe(SALARY + 375);
    expect(r.lopAmount).toBe(2000);
    expect(r.net).toBe(SALARY + 375 - 2000);
  });

  it("overtime outside the month is ignored", () => {
    const r = calc({ attendance: [...present(weekdays), { date: "2026-04-01", status: "PRESENT", overtimeMin: 120, overtimeStatus: "APPROVED" }] });
    expect(r.overtimePay).toBe(0);
  });

  it("exposes every contract field", () => {
    const r = calc();
    for (const key of ["overtimeHours", "overtimePay", "lopDays", "lopAmount", "workingDays", "paidLeaveDays", "unpaidLeaveDays", "halfDays", "absentDays", "gross", "net"]) {
      expect(r, key).toHaveProperty(key);
    }
  });
});

describe("computeOvertimeMinutes (single source, no double counting)", () => {
  const workEnd = new Date("2026-03-02T18:00:00+05:30");
  const at = (hhmm: string) => new Date(`2026-03-02T${hhmm}:00+05:30`);

  it("is zero when checking out before the standard end", () => {
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("17:30") })).toBe(0);
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: null })).toBe(0);
  });

  it("counts the time from the standard end to check-out", () => {
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("20:15") })).toBe(135);
  });

  it("a manual session after check-out adds its own time", () => {
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("19:00"), sessions: [{ start: at("20:00"), end: at("21:00") }] })).toBe(120);
  });

  it("a manual session that overlaps the automatic window is not counted twice", () => {
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("20:00"), sessions: [{ start: at("19:00"), end: at("21:00") }] })).toBe(180);
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("20:00"), sessions: [{ start: at("19:00"), end: at("19:30") }] })).toBe(120);
  });

  it("a manual session before the standard end is clipped to the standard end", () => {
    expect(computeOvertimeMinutes({ workEnd, checkOutAt: at("17:00"), sessions: [{ start: at("17:30"), end: at("19:00") }] })).toBe(60);
  });

  it("ignores open or reversed sessions", () => {
    expect(computeOvertimeMinutes({ workEnd, sessions: [{ start: at("19:00"), end: null }] })).toBe(0);
    expect(computeOvertimeMinutes({ workEnd, sessions: [{ start: at("20:00"), end: at("19:00") }] })).toBe(0);
  });
});
