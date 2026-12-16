import { describe, it, expect } from "vitest";
import {
  buildAttendanceCsv,
  buildAttendanceCsvRow,
  summariseAttendance,
  ATTENDANCE_CSV_HEADERS,
} from "../../artifacts/agency-os/src/lib/attendance-utils";

const present = {
  date: "2026-12-01",
  userName: "Asha",
  status: "PRESENT",
  isLate: false,
  checkInAt: "2026-12-01T03:30:00.000Z", // 09:00 IST
  checkOutAt: "2026-12-01T12:30:00.000Z", // 18:00 IST, 9 h gross
  breakDurationMin: 60,
  overtimeCheckInAt: "2026-12-01T13:00:00.000Z", // 18:30 IST
  overtimeCheckOutAt: "2026-12-01T15:00:00.000Z", // 20:30 IST, 2 h
};

describe("attendance CSV row", () => {
  it("separates overtime from net working hours and uses IST times", () => {
    const row = buildAttendanceCsvRow(present);
    expect(row).toEqual([
      "2026-12-01", "Asha", "PRESENT", "No", "09:00", "18:00", 60, "18:30 - 20:30", "8.00", "2.00", "10.00",
    ]);
    expect(row.length).toBe(ATTENDANCE_CSV_HEADERS.length);
  });

  it("exports the real status for absent, leave and half-day rows (never On Time)", () => {
    for (const status of ["ABSENT", "ON_LEAVE", "HALF_DAY"]) {
      const row = buildAttendanceCsvRow({ date: "2026-12-02", userName: "B", status, isLate: false });
      expect(row[2]).toBe(status);
      expect(row.join(",")).not.toMatch(/On Time/);
    }
  });

  it("flags late arrivals and shows an open overtime window", () => {
    const row = buildAttendanceCsvRow({ ...present, isLate: true, overtimeCheckOutAt: null });
    expect(row[3]).toBe("Yes");
    expect(row[7]).toBe("18:30 - Working");
    expect(row[9]).toBe("0.00");
  });

  it("quotes cells and neutralises formulas", () => {
    const csv = buildAttendanceCsv([{ ...present, userName: "=SUM(A1)" }]);
    const lines = csv.split("\n");
    expect(lines[0].startsWith('"Date","Employee","Status"')).toBe(true);
    expect(lines[1]).toContain(`"'=SUM(A1)"`);
  });
});

describe("attendance summary", () => {
  it("counts a half day as 0.5, not a full present day", () => {
    const s = summariseAttendance([
      { status: "PRESENT" }, { status: "PRESENT", isLate: true }, { status: "HALF_DAY" },
      { status: "ABSENT" }, { status: "ON_LEAVE" },
    ]);
    expect(s.presentDays).toBe(2.5);
    expect(s.fullDays).toBe(2);
    expect(s.halfDays).toBe(1);
    expect(s.absent).toBe(1);
    expect(s.leave).toBe(1);
    expect(s.late).toBe(1);
  });
});

import { firstDayOfNextMonthLabel, monthLabel, nextMonthKey } from "../../artifacts/agency-os/src/lib/month-labels";

describe("month labels", () => {
  it("labels a month key without time zone drift", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(monthLabel("2026-01", "short")).toBe("Jan 2026");
    expect(monthLabel("garbage")).toBe("garbage");
  });
  it("rolls over the year", () => {
    expect(nextMonthKey("2026-12")).toBe("2027-01");
    expect(firstDayOfNextMonthLabel("2026-12")).toBe("1 Jan 2027");
  });
});
