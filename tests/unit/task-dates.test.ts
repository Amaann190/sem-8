import { describe, it, expect } from "vitest";
import {
  dateFieldPatch,
  dayInputToISO,
  dayInputValue,
  formatTaskDateTime,
  formatTaskDay,
  isDueToday,
  isOverdueTask,
  taskDay,
} from "../../artifacts/agency-os/src/components/tasks/task-dates";

describe("task date rule: a due date is an IST calendar day", () => {
  it("reads the IST day of a stored instant", () => {
    expect(taskDay("2026-12-20T00:00:00.000Z")).toBe("2026-12-20");
    // 20:00 UTC on 20 Dec is 01:30 IST on 21 Dec
    expect(taskDay("2026-12-20T20:00:00.000Z")).toBe("2026-12-21");
    expect(taskDay("2026-12-20")).toBe("2026-12-20");
    expect(taskDay(null)).toBeNull();
    expect(taskDay("not a date")).toBeNull();
  });

  it("card, feed and chip agree for a due date that carries a time", () => {
    const task = { dueDate: "2026-12-20T20:00:00.000Z", status: "TODO" };
    // IST day is 21 Dec: not due or overdue on the 20th, due today on the 21st, overdue on the 22nd
    expect(isDueToday(task.dueDate, "2026-12-20")).toBe(false);
    expect(isDueToday(task.dueDate, "2026-12-21")).toBe(true);
    expect(isOverdueTask(task, "2026-12-21")).toBe(false);
    expect(isOverdueTask(task, "2026-12-22")).toBe(true);
    expect(formatTaskDay(task.dueDate)).toBe("21 Dec");
    expect(dayInputValue(task.dueDate)).toBe("2026-12-21");
  });

  it("finished tasks are never overdue", () => {
    expect(isOverdueTask({ dueDate: "2026-01-01T00:00:00.000Z", status: "DONE" }, "2026-12-16")).toBe(false);
    expect(isOverdueTask({ dueDate: "2026-01-01T00:00:00.000Z", status: "COMPLETED" }, "2026-12-16")).toBe(false);
    expect(isOverdueTask({ dueDate: null, status: "TODO" }, "2026-12-16")).toBe(false);
  });

  it("formats days and instants", () => {
    expect(formatTaskDay("2026-12-05T00:00:00.000Z", true)).toBe("05 Dec 2026");
    expect(formatTaskDay(null)).toBe("");
    expect(formatTaskDateTime("2026-12-16T10:00:00.000Z")).toBe("16 Dec 2026, 03:30 pm");
    expect(formatTaskDateTime("2026-12-16T18:30:00.000Z", false)).toBe("17 Dec, 12:00 am");
    expect(formatTaskDateTime(null)).toBe("N/A");
  });

  it("sends a picked day as UTC midnight, which keeps the same IST day", () => {
    expect(dayInputToISO("2026-12-20")).toBe("2026-12-20T00:00:00.000Z");
    expect(taskDay(dayInputToISO("2026-12-20"))).toBe("2026-12-20");
    expect(dayInputToISO("")).toBeNull();
    expect(dayInputToISO("20/12/2026")).toBeNull();
  });
});

describe("dateFieldPatch: send a date only when its day changed", () => {
  it("leaves an unchanged day out (no false 'Deadline Changed')", () => {
    expect(dateFieldPatch("2026-12-20T00:00:00.000Z", "2026-12-20")).toBeUndefined();
    // the form shows the IST day (21 Dec) of a value stored with a time; saving it untouched changes nothing
    expect(dateFieldPatch("2026-12-20T20:00:00.000Z", "2026-12-21")).toBeUndefined();
    expect(dateFieldPatch(null, "")).toBeUndefined();
  });

  it("sends the new day, or null when it was cleared", () => {
    expect(dateFieldPatch("2026-12-20T00:00:00.000Z", "2026-12-22")).toBe("2026-12-22T00:00:00.000Z");
    expect(dateFieldPatch(null, "2026-12-22")).toBe("2026-12-22T00:00:00.000Z");
    expect(dateFieldPatch("2026-12-20T00:00:00.000Z", "")).toBeNull();
  });
});
