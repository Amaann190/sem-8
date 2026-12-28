import { describe, expect, it } from "vitest";
import { canDeleteReport, isReportManager } from "../../artifacts/agency-os/src/components/reports/report-status";

describe("work report buttons match the server", () => {
  it("the Reports module alone does not make a report reviewer", () => {
    expect(isReportManager({ systemRole: "EMPLOYEE", allowedModules: ["reports"] })).toBe(false);
    expect(isReportManager({ systemRole: "MANAGER" })).toBe(true);
  });
  it("nobody is offered Delete on their own approved report, reviewers included", () => {
    expect(canDeleteReport({ userId: "me", status: "Approved" }, "me", true)).toBe(false);
    expect(canDeleteReport({ userId: "me", status: "Draft" }, "me", true)).toBe(true);
    expect(canDeleteReport({ userId: "other", status: "Approved" }, "me", true)).toBe(true);
  });
});
