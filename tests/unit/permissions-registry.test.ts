import { describe, expect, it } from "vitest";
import {
  MODULE_ALIASES,
  MODULE_PERMISSIONS,
  PERMISSION_KEYS,
  RBAC_MODULES,
  SUPER_ADMIN_PERMISSIONS,
  MANAGER_DEFAULT_PERMISSIONS,
  DEFAULT_EMPLOYEE_PERMISSIONS,
  canManageModuleSection,
  getModulePermissions,
  hasConfiguredModule,
  isManagerRole,
  isPermissionKey,
  normalizeModuleKey,
  normalizePermissionKey,
} from "@workspace/permissions";
import * as web from "../../artifacts/agency-os/src/lib/permissions";

describe("permission registry", () => {
  it("every bundle, default and super-admin key is a registered permission", () => {
    const all = new Set<string>(PERMISSION_KEYS);
    for (const [mod, keys] of Object.entries(MODULE_PERMISSIONS)) for (const k of keys) expect(all.has(k), `${mod}: ${k}`).toBe(true);
    for (const k of [...SUPER_ADMIN_PERMISSIONS, ...MANAGER_DEFAULT_PERMISSIONS, ...DEFAULT_EMPLOYEE_PERMISSIONS]) expect(all.has(k), k).toBe(true);
    for (const k of PERMISSION_KEYS) expect(SUPER_ADMIN_PERMISSIONS, k).toContain(k);
  });

  it("maps old module and permission spellings to the canonical ones", () => {
    expect(normalizeModuleKey("leave")).toBe("leaves");
    expect(normalizeModuleKey("purchase_orders")).toBe("purchaseOrders");
    expect(normalizeModuleKey("users")).toBe("team");
    expect(MODULE_ALIASES.userManagement).toBe("team");
    expect(normalizePermissionKey("leaves.approve")).toBe("leave.approve");
    expect(normalizePermissionKey("purchaseOrders.edit")).toBe("purchase_orders.edit");
    expect(normalizePermissionKey("team.manage")).toBe("users.manage");
    expect(normalizePermissionKey("leave.approve")).toBe("leave.approve");
    expect(isPermissionKey(normalizePermissionKey("leaves.view"))).toBe(true);
  });

  it("the leave module (either spelling) grants the same permissions", () => {
    expect(getModulePermissions(["leave"])).toEqual(getModulePermissions(["leaves"]));
    expect(hasConfiguredModule(["leave"], "leaves")).toBe(true);
    expect(canManageModuleSection("EMPLOYEE", "purchase_orders", ["purchaseOrders"])).toBe(true);
  });

  it("the RBAC matrix covers every resource the server checks", () => {
    for (const r of ["meetings", "time", "attachments", "proposals", "sales", "expenses", "payroll", "leave", "purchase_orders"]) {
      expect(RBAC_MODULES).toContain(r);
    }
  });

  it("manage permissions are not granted by a module switch to ordinary employees", () => {
    expect(getModulePermissions(["leaves", "attendance"])).not.toContain("leave.approve");
    expect(getModulePermissions(["leaves", "attendance"])).not.toContain("attendance.manage");
    expect(getModulePermissions(["leaves", "attendance"], { includeManage: true })).toContain("leave.approve");
  });

  it("role matching is exact, not substring", () => {
    expect(isManagerRole("HR")).toBe(true);
    expect(isManagerRole("three d artist")).toBe(false);
    expect(isManagerRole("THREE_D_ARTIST")).toBe(false);
    expect(web.isManagerOrAdminRole({ systemRole: "THREE_D_ARTIST" })).toBe(false);
    expect(web.isManagerOrAdminRole({ systemRole: "Account Manager" })).toBe(true);
  });

  it("the web app and the server agree on module access", () => {
    expect(web.hasModuleAccess(["leave"], "leaves")).toBe(true);
    expect(web.hasModuleAccess(["finance"], "expenses")).toBe(true);
    expect(web.hasExplicitModuleAccess(["team"], "users")).toBe(true);
    expect(web.hasModuleAccess([], "tasks", "DESIGNER")).toBe(true);
    // A role name grants a non-manager nothing on the server, so the menu must not promise it.
    expect(web.hasModuleAccess([], "content", "DESIGNER")).toBe(false);
    expect(web.hasModuleAccess([], "sales", "SALES_EXECUTIVE")).toBe(false);
    expect(web.hasModuleAccess([], "content", "MANAGER")).toBe(true);
    // Finance covers its parts; one part covers neither the others nor "finance".
    expect(web.hasModuleAccess(["invoices"], "quotations")).toBe(false);
    expect(web.hasModuleAccess(["invoices"], "finance")).toBe(false);
    expect(web.hasModuleAccess([], "finance", "DESIGNER")).toBe(false);
    expect(web.hasModuleAccess([], "finance", "SUPER_ADMIN")).toBe(true);
  });
});
