import { describe, it, expect } from "vitest";
import {
  addDaysToDateString,
  daysFromTodayIST,
  isoToISTLocal,
  istLocalToISO,
  monthKeyIST,
  toISTDateString,
} from "../../artifacts/agency-os/src/lib/ist";

describe("IST helpers", () => {
  it("uses the IST calendar day, not the UTC day", () => {
    // 20:00 UTC on 30 Jun is 01:30 IST on 1 Jul
    expect(toISTDateString("2026-06-30T20:00:00.000Z")).toBe("2026-07-01");
    expect(monthKeyIST("2026-06-30T20:00:00.000Z")).toBe("2026-07");
    // 18:29 UTC is still the same IST day (23:59)
    expect(toISTDateString("2026-06-30T18:29:00.000Z")).toBe("2026-06-30");
  });

  it("reads datetime-local values as IST", () => {
    expect(istLocalToISO("2026-12-16T09:30")).toBe("2026-12-16T04:00:00.000Z");
    expect(isoToISTLocal("2026-12-16T04:00:00.000Z")).toBe("2026-12-16T09:30");
    expect(istLocalToISO("")).toBe("");
    expect(istLocalToISO("not a date")).toBe("");
    expect(isoToISTLocal(null)).toBe("");
  });

  it("round-trips across midnight", () => {
    const local = "2026-03-01T00:15";
    expect(isoToISTLocal(istLocalToISO(local))).toBe(local);
  });

  it("adds calendar days without time zone drift", () => {
    expect(addDaysToDateString("2026-02-27", 2)).toBe("2026-03-01");
    expect(addDaysToDateString("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDateString("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("counts days from today", () => {
    expect(daysFromTodayIST(toISTDateString(new Date()))).toBe(0);
  });
});
