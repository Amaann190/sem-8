import { describe, it, expect } from "vitest";
import { getUserModules, hasModuleAccess } from "../../artifacts/agency-os/src/lib/permissions";
import { CORE_EMPLOYEE_MODULES, getEffectiveModules } from "@workspace/permissions";

const PERMISSION_TO_MODULE: Record<string, string> = {
  "crm.view": "crm",
  "crm.edit": "crm",
  "finance.view": "finance",
  "invoices.view": "invoices",
  "meetings.view": "meetings",
  "attendance.view": "attendance",
  "reports.view": "reports",
};

describe("Permission Helpers Unit Tests", () => {
  it("should map permissions to modules accurately", () => {
    expect(PERMISSION_TO_MODULE["crm.view"]).toBe("crm");
    expect(PERMISSION_TO_MODULE["invoices.view"]).toBe("invoices");
    expect(PERMISSION_TO_MODULE["meetings.view"]).toBe("meetings");
  });

  it("should check module permissions correctly with array format", () => {
    const modules = ["crm", "finance", "meetings"];
    expect(hasModuleAccess(modules, "crm")).toBe(true);
    expect(hasModuleAccess(modules, "attendance")).toBe(true); // core employee module, granted by the server too
    expect(hasModuleAccess(modules, "content")).toBe(false);
  });

  it("should maintain backward compatibility for string representation", () => {
    const jsonStr = '["crm", "meetings"]';
    expect(hasModuleAccess(jsonStr, "meetings")).toBe(true);
    expect(hasModuleAccess(jsonStr, "finance")).toBe(false);

    const csvStr = "crm, meetings, finance";
    expect(hasModuleAccess(csvStr, "finance")).toBe(true);
    expect(hasModuleAccess(csvStr, "content")).toBe(false);
  });

  it("should expose the default employee workspace when no modules are selected", () => {
    expect(getUserModules([])).toEqual(expect.arrayContaining(["tasks", "attendance", "leaves", "reports"]));
    expect(hasModuleAccess([], "tasks")).toBe(true);
    expect(hasModuleAccess([], "attendance")).toBe(true);
    expect(hasModuleAccess([], "leaves")).toBe(true);
    expect(hasModuleAccess([], "reports")).toBe(true);
    expect(hasModuleAccess([], "content")).toBe(false);
  });

  it("explicit module selections keep the core employee modules, exactly as the server grants them", () => {
    const modules = ["content", "projects", "tasks"];
    expect(getUserModules(modules)).toEqual(expect.arrayContaining(modules));
    expect(getUserModules(modules)).toEqual(expect.arrayContaining(["attendance", "leaves"]));
    expect(hasModuleAccess(modules, "content")).toBe(true);
    expect(hasModuleAccess(modules, "projects")).toBe(true);
    expect(hasModuleAccess(modules, "attendance")).toBe(true);
    expect(hasModuleAccess(modules, "leaves")).toBe(true);
    expect(hasModuleAccess(modules, "finance")).toBe(false);
    expect(hasModuleAccess(["content"], "reports")).toBe(false); // the server does not add reports either
  });

  it("the web app and the server use one function: same list for the same input", () => {
    const inputs: unknown[] = [undefined, null, [], ["content"], ["finance", "clients"], "invoices,content", '["projects"]'];
    for (const input of inputs) {
      const server = getEffectiveModules(input);
      const web = getUserModules(input);
      // the web app only adds alternate spellings on top of the server's list
      expect(web).toEqual(expect.arrayContaining(server));
      for (const core of CORE_EMPLOYEE_MODULES) expect(server).toContain(core);
    }
    // the role fallback is for manager-class roles (the server gives them those permissions), only when nothing is configured
    expect(getUserModules([], "MANAGER")).toEqual(expect.arrayContaining(["dashboard", "content", "time", "tasks", "attendance", "leaves"]));
    expect(getUserModules(["clients"], "MANAGER")).not.toContain("content");
    // any other role gets what the server gives it: the employee defaults
    expect(getUserModules([], "DESIGNER").sort()).toEqual(getUserModules([]).sort());
  });
});
