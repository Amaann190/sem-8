import { describe, expect, it } from "vitest";
import {
  canDeleteReport,
  canReviewReport,
  countReportsByStatus,
  isPendingReview,
  isReportManager,
  normalizeReportStatus,
  REPORT_STATUS,
} from "../../artifacts/agency-os/src/components/reports/report-status";
import {
  clampHours,
  clampPercent,
  computePeriodRange,
  reportTitleFor,
  sumHours,
  validateDateRange,
} from "../../artifacts/agency-os/src/components/reports/report-period";
import { normalizeProject, reportSyncKey, toPayload, toFormData } from "../../artifacts/agency-os/src/components/reports/report-form";
import { computeTaskStats, dueLabel, formatDay } from "../../artifacts/agency-os/src/components/dashboard/employee/employee-task-stats";
import { currentWeekIST, dayParts, greetingIST, todayLabelIST } from "../../artifacts/agency-os/src/components/dashboard/dashboard-time";

describe("work report review buttons", () => {
  it("Approve / Request Changes show only for a manager who is not the author, on a reviewable status", () => {
    for (const s of ["Submitted", "Resubmitted", "Under Review"]) expect(canReviewReport(s, true, false)).toBe(true);
    for (const s of ["Draft", "Needs Changes", "Approved", "Archived", "", "bogus"]) expect(canReviewReport(s, true, false)).toBe(false);
    expect(canReviewReport("Submitted", false, false)).toBe(false);
    expect(canReviewReport("Submitted", true, true)).toBe(false);
    expect(canReviewReport("SUBMITTED", true, false)).toBe(true);
  });
});

describe("work report statuses", () => {
  it("uses the server's spelling and tolerates the old upper-case one", () => {
    expect(REPORT_STATUS.SUBMITTED).toBe("Submitted");
    expect(REPORT_STATUS.NEEDS_CHANGES).toBe("Needs Changes");
    expect(normalizeReportStatus("SUBMITTED")).toBe("Submitted");
    expect(normalizeReportStatus("NEEDS_CHANGES")).toBe("Needs Changes");
    expect(normalizeReportStatus("under review")).toBe("Under Review");
    expect(normalizeReportStatus("nonsense")).toBe("");
    expect(normalizeReportStatus(undefined)).toBe("");
  });

  it("counts real server statuses (the dashboard counts used to be always 0)", () => {
    const counts = countReportsByStatus([
      { status: "Submitted" },
      { status: "Resubmitted" },
      { status: "Under Review" },
      { status: "Needs Changes" },
      { status: "Approved" },
      { status: "Approved" },
      { status: "Draft" },
      { status: "Archived" },
    ]);
    expect(counts).toEqual({ total: 8, pendingReview: 3, needsChanges: 1, approved: 2, draft: 1, archived: 1 });
    expect(isPendingReview("Resubmitted")).toBe(true);
    expect(isPendingReview("Approved")).toBe(false);
  });

  it("matches the server's manager definition without substring matching", () => {
    expect(isReportManager({ systemRole: "MANAGER" })).toBe(true);
    expect(isReportManager({ systemRole: "EMPLOYEE", role: "PROJECT_MANAGER" })).toBe(true);
    expect(isReportManager({ systemRole: "SUPER_ADMIN" })).toBe(true);
    expect(isReportManager({ systemRole: "EMPLOYEE", isDelegatedAdmin: true })).toBe(true);
    // the "reports" module only lets an account see reports; editing or deleting others' needs reports.approve
    expect(isReportManager({ systemRole: "EMPLOYEE", allowedModules: ["tasks", "reports"] })).toBe(false);
    expect(isReportManager({ systemRole: "EMPLOYEE", allowedModules: ["tasks"] })).toBe(false);
    // substring look-alikes are not managers
    expect(isReportManager({ systemRole: "SUPPORT_LEADER" })).toBe(false);
    expect(isReportManager({ systemRole: "EMPLOYEE", role: "Leadership Intern" })).toBe(false);
    expect(isReportManager(null)).toBe(false);
  });

  it("lets an owner delete only their own Draft, a manager any report", () => {
    expect(canDeleteReport({ userId: "u1", status: "Draft" }, "u1", false)).toBe(true);
    expect(canDeleteReport({ userId: "u1", status: "Needs Changes" }, "u1", false)).toBe(false);
    expect(canDeleteReport({ userId: "u2", status: "Draft" }, "u1", false)).toBe(false);
    expect(canDeleteReport({ userId: "u2", status: "Approved" }, "u1", true)).toBe(true);
  });
});

describe("report period dates", () => {
  it("Monthly covers the whole month", () => {
    expect(computePeriodRange("Monthly", "2026-12-16")).toEqual({ startDate: "2026-12-01", endDate: "2026-12-31" });
    expect(computePeriodRange("Monthly", "2028-02-10")).toEqual({ startDate: "2028-02-01", endDate: "2028-02-29" });
  });

  it("Weekly is Monday to Sunday", () => {
    // 2026-12-16 is a Wednesday
    expect(computePeriodRange("Weekly", "2026-12-16")).toEqual({ startDate: "2026-12-14", endDate: "2026-12-20" });
    // a Sunday belongs to the week that started the Monday before
    expect(computePeriodRange("Weekly", "2026-12-20")).toEqual({ startDate: "2026-12-14", endDate: "2026-12-20" });
    // across a month and a year boundary
    expect(computePeriodRange("Weekly", "2026-12-31")).toEqual({ startDate: "2026-12-28", endDate: "2027-01-03" });
  });

  it("Daily is one day, and an unknown period behaves like Daily", () => {
    expect(computePeriodRange("Daily", "2026-12-16")).toEqual({ startDate: "2026-12-16", endDate: "2026-12-16" });
    expect(computePeriodRange("Whatever", "2026-12-16")).toEqual({ startDate: "2026-12-16", endDate: "2026-12-16" });
  });

  it("defaults to today in IST and ignores a malformed reference", () => {
    const range = computePeriodRange("Monthly");
    expect(range.startDate.endsWith("-01")).toBe(true);
    expect(computePeriodRange("Daily", "garbage").startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("builds titles from the period", () => {
    expect(reportTitleFor("Monthly", "2026-12-01")).toBe("Work Report - December 2026");
    expect(reportTitleFor("Weekly", "2026-12-14")).toBe("Work Report - Week of Dec 14, 2026");
    expect(reportTitleFor("Daily", "2026-12-16")).toBe("Work Report - Dec 16, 2026");
  });

  it("validates the range", () => {
    expect(validateDateRange("2026-12-01", "2026-12-31")).toBeNull();
    expect(validateDateRange("2026-12-31", "2026-12-01")).toMatch(/on or before/);
    expect(validateDateRange("", "2026-12-01")).toMatch(/Choose/);
    expect(validateDateRange("2026-02-30", "2026-03-01")).toMatch(/Choose/);
  });
});

describe("report numbers and form", () => {
  it("rounds hours and clamps inputs", () => {
    expect(sumHours([1.1, 2.2])).toBe(3.3);
    expect(sumHours(["1", null, undefined, 0.5])).toBe(1.5);
    expect(clampHours(-4)).toBe(0);
    expect(clampHours("2.456")).toBe(2.46);
    expect(clampPercent(250)).toBe(100);
    expect(clampPercent(-3)).toBe(0);
    expect(clampPercent("abc")).toBe(0);
  });

  it("gives entries without an id the same id every time", () => {
    const a = normalizeProject({ projectName: "X" }, 2);
    const b = normalizeProject({ projectName: "X" }, 2);
    expect(a.id).toBe("entry-3");
    expect(a.id).toBe(b.id);
    expect(normalizeProject({ id: "keep" }, 0).id).toBe("keep");
  });

  it("clamps numbers in the saved payload", () => {
    const form = toFormData({
      id: "r1",
      userId: "u1",
      status: "Draft",
      projects: [{ id: "p1", completionPercentage: 140, hoursSpent: -2 }, { id: "p2", hoursSpent: 1.234 }],
    });
    const payload = toPayload({ ...form, projects: form.projects.map((p) => ({ ...p, completionPercentage: 140, hoursSpent: p.id === "p1" ? -2 : 1.234 })) });
    expect(payload.projects[0]).toMatchObject({ completionPercentage: 100, hoursSpent: 0 });
    expect(payload.projects[1].hoursSpent).toBe(1.23);
  });

  it("changes the sync key only when the server copy changes", () => {
    const base = { id: "r1", updatedAt: "t1", status: "Draft", currentVersion: 1 };
    expect(reportSyncKey(base)).toBe(reportSyncKey({ ...base }));
    expect(reportSyncKey(base)).not.toBe(reportSyncKey({ ...base, updatedAt: "t2" }));
  });
});

describe("employee dashboard task counters (IST)", () => {
  const today = "2026-12-16";
  const tasks = [
    { id: "a", status: "TODO", dueDate: "2026-12-16T05:00:00.000Z" }, // due today
    { id: "b", status: "IN_PROGRESS", dueDate: "2026-12-15T10:00:00.000Z" }, // overdue
    { id: "c", status: "DONE", dueDate: "2026-12-10T10:00:00.000Z" }, // done, not overdue
    { id: "d", status: "TODO", dueDate: null },
  ];

  it("a task due today is due today, not overdue", () => {
    const stats = computeTaskStats(tasks, {}, today);
    expect(stats.dueToday).toBe(1);
    expect(stats.overdueTasks).toBe(1);
    expect(stats.doneTasks).toBe(1);
    expect(stats.runningTasks).toBe(1);
    expect(stats.approvedTasks).toBe(4);
    expect(stats.progressPct).toBe(25);
  });

  it("uses the IST day, not the UTC day, for a late-evening UTC timestamp", () => {
    // 20:00 UTC on 15 Dec is 01:30 IST on 16 Dec => due today in IST
    const stats = computeTaskStats([{ id: "x", status: "TODO", dueDate: "2026-12-15T20:00:00.000Z" }], {}, today);
    expect(stats.dueToday).toBe(1);
    expect(stats.overdueTasks).toBe(0);
  });

  it("prefers the server summary", () => {
    const stats = computeTaskStats(tasks, { overdueTasks: 7, tasksDueToday: 3, completedTasks: 2, runningTasks: 5, approvedTasks: 9 }, today);
    expect(stats).toMatchObject({ overdueTasks: 7, dueToday: 3, doneTasks: 2, runningTasks: 5, approvedTasks: 9 });
  });

  it("labels due dates by IST day", () => {
    expect(dueLabel("2026-12-16T05:00:00.000Z", today)).toEqual({ text: "Due Today", tone: "today" });
    expect(dueLabel("2026-12-17T05:00:00.000Z", today)).toEqual({ text: "Due Tomorrow", tone: "tomorrow" });
    expect(dueLabel("2026-12-12T05:00:00.000Z", today)).toEqual({ text: "Overdue · 12 Dec", tone: "overdue" });
    expect(dueLabel("2027-01-05T05:00:00.000Z", today)).toEqual({ text: "Due 05 Jan 2027", tone: "later" });
    expect(dueLabel(null, today).tone).toBe("none");
    expect(formatDay("2026-12-03")).toBe("03 Dec");
  });
});

describe("dashboard time helpers", () => {
  it("greets by the IST hour", () => {
    // 20:00 UTC = 01:30 IST next day => morning
    expect(greetingIST(new Date("2026-12-15T20:00:00.000Z"))).toBe("Good morning");
    // 07:00 UTC = 12:30 IST => afternoon
    expect(greetingIST(new Date("2026-12-16T07:00:00.000Z"))).toBe("Good afternoon");
    // 14:00 UTC = 19:30 IST => evening
    expect(greetingIST(new Date("2026-12-16T14:00:00.000Z"))).toBe("Good evening");
  });

  it("labels today and the week in IST", () => {
    expect(todayLabelIST(new Date("2026-12-15T20:00:00.000Z"))).toBe("Wednesday, 16 Dec 2026");
    const week = currentWeekIST(new Date("2026-12-31T10:00:00.000Z"));
    expect(week.days[0]).toBe("2026-12-28");
    expect(week.days[6]).toBe("2027-01-03");
    expect(week.startMonth).toBe("2026-12");
    expect(week.endMonth).toBe("2027-01");
    expect(dayParts("2026-12-16")).toEqual({ weekday: "Wed", dayOfMonth: 16 });
  });
});
