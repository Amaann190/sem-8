// Where notification links lead, which of them a user may open, and the page kept across sign-in.
import { describe, expect, it } from "vitest";
import {
  canOpenPath,
  matchRoute,
  notificationTarget,
  returnPathAfterLogin,
} from "../../artifacts/agency-os/src/lib/route-registry";
import { hasModuleAccess } from "../../artifacts/agency-os/src/lib/permissions";
import { sortCompletedTasks } from "../../artifacts/agency-os/src/components/tasks/task-constants";

const admin = { systemRole: "SUPER_ADMIN" };
const staff = { systemRole: "EMPLOYEE", allowedModules: ["projects", "tasks"] };

describe("notification links", () => {
  it("opens the record on the reader's own portal, for new and old stored notifications", () => {
    const project = { referenceType: "PROJECT", referenceId: "p1", actionUrl: "/projects/p1" };
    expect(notificationTarget(project, admin)).toBe("/projects?id=p1");
    expect(notificationTarget(project, staff)).toBe("/employee/projects?id=p1");
    expect(notificationTarget({ type: "TASK", referenceId: "t1", actionUrl: "/tasks" }, staff)).toBe("/employee/tasks?id=t1");
    expect(notificationTarget({ type: "LEAVE", referenceId: "l1" }, staff)).toBe("/employee/leave?id=l1");
    for (const user of [admin, staff]) {
      for (const type of ["TASK", "PROJECT", "MEETING", "LEAVE", "CONTENT", "WORK_REPORT", "DAILY_OPS_REPORT", "OVERTIME", "IDEATION"]) {
        const target = notificationTarget({ type, referenceId: "x" }, user)!;
        expect(matchRoute(target), `${type} -> ${target}`).not.toBeNull();
      }
    }
    expect(notificationTarget({ type: "ANNOUNCEMENT" }, staff)).toBeNull();
  });

  it("keeps the old /projects/:id address routable", () => {
    expect(matchRoute("/projects/abc")?.params.id).toBe("abc");
  });

  it("lets an invitee without Meetings open one meeting, but not the section", () => {
    expect(canOpenPath(staff, "/employee/meetings?id=m1")).toBe(true);
    expect(canOpenPath(staff, "/employee/meetings")).toBe(false);
  });
});

describe("page asked for before signing in", () => {
  it("is restored only when it is an in-app page the user may open", () => {
    expect(returnPathAfterLogin("/employee/tasks?id=t1", staff)).toBe("/employee/tasks?id=t1");
    expect(returnPathAfterLogin("/settings/users", staff)).toBeNull();
    expect(returnPathAfterLogin("//evil.example/x", staff)).toBeNull();
    expect(returnPathAfterLogin("https://evil.example/", staff)).toBeNull();
  });
});

describe("lists and gates", () => {
  it("shows the most recently finished task first", () => {
    const rows = [{ updatedAt: "2030-01-01" }, { updatedAt: "2030-03-01" }];
    expect(sortCompletedTasks(rows)[0].updatedAt).toBe("2030-03-01");
  });

  it("does not offer quotations to an invoices-only user", () => {
    expect(hasModuleAccess({ systemRole: "EMPLOYEE", allowedModules: ["invoices"] }, "quotations")).toBe(false);
  });
});
