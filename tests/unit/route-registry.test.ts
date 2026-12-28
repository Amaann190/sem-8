import { describe, it, expect } from "vitest";
import {
  ROUTES,
  buildNav,
  canAccessRoute,
  homePath,
  isAdminPortalUser,
  isManagerClass,
  matchRoute,
  pageLabel,
  shellMode,
  type AccessUser,
  type FeatureFlags,
  type RouteEntry,
} from "../../artifacts/agency-os/src/lib/route-registry";

const ON: FeatureFlags = { hawanHub: true, proposals: true };
const OFF: FeatureFlags = { hawanHub: false, proposals: false };

const superAdmin: AccessUser = { systemRole: "SUPER_ADMIN" };
const manager: AccessUser = { systemRole: "MANAGER", allowedModules: ["clients", "projects"] };
const employee: AccessUser = { systemRole: "EMPLOYEE" }; // no configured modules: tasks, attendance, leaves, reports
const designer: AccessUser = { systemRole: "DESIGNER", allowedModules: ["content", "tasks"] };
const finance: AccessUser = { systemRole: "FINANCE_EXECUTIVE", allowedModules: ["finance"] };

function route(path: string): RouteEntry {
  const m = matchRoute(path);
  if (!m) throw new Error(`no route for ${path}`);
  return m.entry;
}
const can = (user: AccessUser | null, path: string, flags: FeatureFlags = ON) => canAccessRoute(user, route(path), flags);
const navPaths = (user: AccessUser | null, mode: "admin" | "employee", flags: FeatureFlags = ON) =>
  buildNav(user, mode, flags).flatMap((g) => g.items.map((i) => i.path));

describe("route registry shape", () => {
  it("has unique ids and unique paths", () => {
    expect(new Set(ROUTES.map((r) => r.id)).size).toBe(ROUTES.length);
    expect(new Set(ROUTES.map((r) => r.path)).size).toBe(ROUTES.length);
  });

  it("matches static and parameterised paths, ignores trailing slash and query", () => {
    expect(matchRoute("/clients")?.entry.id).toBe("clients");
    expect(matchRoute("/clients/")?.entry.id).toBe("clients");
    expect(matchRoute("/clients/abc-123")?.entry.id).toBe("client-detail");
    expect(matchRoute("/clients/abc-123")?.params).toEqual({ id: "abc-123" });
    expect(matchRoute("/tasks?id=5")?.entry.id).toBe("tasks");
    expect(matchRoute("/clients/abc/extra")).toBeNull();
    expect(matchRoute("/nope")).toBeNull();
    expect(pageLabel("/employee/clients")).toBe("My Clients");
    expect(pageLabel("/nope")).toBe("Dashboard");
  });
});

describe("canAccessRoute", () => {
  it("signed-out users get nothing", () => {
    expect(can(null, "/dashboard")).toBe(false);
  });

  it("Super Admin opens everything that is switched on", () => {
    for (const r of ROUTES) expect(canAccessRoute(superAdmin, r, ON)).toBe(true);
  });

  it("a plain employee cannot open /daily-ops or /ai-command-centre even though `reports` is a default module", () => {
    expect(can({ systemRole: "X", allowedModules: ["reports"] }, "/daily-ops")).toBe(false);
    expect(can(employee, "/daily-ops")).toBe(false);
    expect(can(employee, "/ai-command-centre")).toBe(false);
    expect(can(designer, "/daily-ops")).toBe(false);
  });

  it("manager-class roles can open /daily-ops and /ai-command-centre", () => {
    expect(can(manager, "/daily-ops")).toBe(true);
    expect(can(manager, "/ai-command-centre")).toBe(true);
    expect(can({ systemRole: "EMPLOYEE", role: "Project Manager" }, "/daily-ops")).toBe(true); // "Project Manager" normalises to PROJECT_MANAGER
    expect(can({ systemRole: "EMPLOYEE", role: "Three D Artist" }, "/daily-ops")).toBe(false); // exact names only, no substrings
  });

  it("module routes follow the user's modules; finance and its sub-modules count for each other", () => {
    expect(can(employee, "/clients")).toBe(false);
    expect(can(manager, "/clients")).toBe(true);
    expect(can(manager, "/clients/42")).toBe(true);
    expect(can(designer, "/content")).toBe(true);
    expect(can(employee, "/tasks")).toBe(true);
    expect(can(employee, "/attendance")).toBe(true);
    expect(can(finance, "/invoices")).toBe(true);
    expect(can(finance, "/purchase-orders")).toBe(true);
    expect(can({ systemRole: "X", allowedModules: ["invoices"] }, "/expenses")).toBe(true);
    expect(can(employee, "/invoices")).toBe(false);
  });

  it("spellings of a module are equivalent (leave/leaves, purchase_orders/purchaseOrders, users/team)", () => {
    expect(can({ systemRole: "X", allowedModules: ["leave"] }, "/leaves")).toBe(true);
    expect(can({ systemRole: "X", allowedModules: ["purchase_orders"] }, "/purchase-orders")).toBe(true);
    expect(can({ systemRole: "X", allowedModules: ["users"] }, "/users")).toBe(true);
  });

  it("Meetings is offered only to accounts the meetings API lets in", () => {
    for (const p of ["/meetings", "/employee/meetings"]) {
      expect(can({ systemRole: "EMPLOYEE", allowedModules: ["meetings"] }, p)).toBe(true);
      // The Time module alone gets a 403 from the API, whether it is configured or a role default.
      expect(can({ systemRole: "EMPLOYEE", allowedModules: ["time"] }, p)).toBe(false);
      expect(can({ systemRole: "DESIGNER" }, p)).toBe(false);
      expect(can({ systemRole: "MANAGER" }, p)).toBe(true);
    }
  });

  it("settings and user management need their module", () => {
    expect(can(employee, "/settings")).toBe(false);
    expect(can({ systemRole: "X", allowedModules: ["settings"] }, "/settings")).toBe(true);
    expect(can(employee, "/users")).toBe(false);
  });

  it("pages open to everyone signed in stay open", () => {
    for (const p of ["/dashboard", "/employee/dashboard", "/notifications", "/employee/notifications", "/employee/profile", "/approvals"]) {
      expect(can(employee, p)).toBe(true);
    }
  });

  it("a feature flag that is off removes the route for every role, the Super Admin included", () => {
    expect(can(superAdmin, "/proposals", OFF)).toBe(false);
    expect(can(finance, "/proposals", OFF)).toBe(false);
    expect(can(finance, "/proposals", ON)).toBe(true);
    expect(can(superAdmin, "/hawan", OFF)).toBe(false);
    expect(can(superAdmin, "/hawan", ON)).toBe(true);
  });

  it("superAdmin-only entries reject everyone else", () => {
    const only: RouteEntry = { id: "x", path: "/x", label: "X", icon: "settings", access: { superAdmin: true } };
    expect(canAccessRoute(superAdmin, only, ON)).toBe(true);
    expect(canAccessRoute(manager, only, ON)).toBe(false);
  });
});

describe("roles and portals", () => {
  it("isManagerClass uses the exact manager list", () => {
    expect(isManagerClass({ systemRole: "MANAGER" })).toBe(true);
    expect(isManagerClass({ systemRole: "EMPLOYEE", role: "HR" })).toBe(true);
    expect(isManagerClass({ systemRole: "THREE_D_ARTIST" })).toBe(false);
    expect(isManagerClass(null)).toBe(false);
  });

  it("isAdminPortalUser mirrors the login page", () => {
    expect(isAdminPortalUser(superAdmin)).toBe(true);
    expect(isAdminPortalUser(manager)).toBe(true);
    expect(isAdminPortalUser(employee)).toBe(false);
    expect(isAdminPortalUser({ systemRole: "EMPLOYEE", isDelegatedAdmin: true, portalMode: "MODE_2" })).toBe(true);
    expect(isAdminPortalUser({ systemRole: "EMPLOYEE", isDelegatedAdmin: true, portalMode: "MODE_1" })).toBe(false);
  });

  it("home and shell mode", () => {
    expect(homePath(manager)).toBe("/dashboard");
    expect(homePath(employee)).toBe("/employee/dashboard");
    expect(shellMode(manager, "/clients")).toBe("admin");
    expect(shellMode(manager, "/employee/profile")).toBe("employee");
    expect(shellMode(employee, "/invoices")).toBe("employee");
  });
});

describe("buildNav", () => {
  it("shows an employee only their own entries, with employee paths", () => {
    const paths = navPaths(employee, "employee");
    expect(paths).toContain("/employee/dashboard");
    expect(paths).toContain("/employee/tasks");
    expect(paths).toContain("/employee/attendance");
    expect(paths).toContain("/employee/leave");
    expect(paths).toContain("/employee/profile");
    expect(paths).not.toContain("/daily-ops");
    expect(paths).not.toContain("/clients");
    expect(paths).not.toContain("/employee/clients");
    expect(paths).not.toContain("/invoices");
    expect(paths).not.toContain("/settings");
    expect(paths.every((p) => canAccessRoute(employee, route(p), ON))).toBe(true);
  });

  it("gives the Super Admin the full admin menu and hides flagged-off entries", () => {
    const on = navPaths(superAdmin, "admin", ON);
    expect(on).toEqual(expect.arrayContaining(["/dashboard", "/ai-command-centre", "/daily-ops", "/clients", "/users", "/settings", "/proposals", "/hawan"]));
    const off = navPaths(superAdmin, "admin", OFF);
    expect(off).not.toContain("/proposals");
    expect(off).not.toContain("/hawan");
  });

  it("manager sees daily ops, an employee-class user does not", () => {
    expect(navPaths(manager, "admin")).toContain("/daily-ops");
    expect(navPaths({ systemRole: "MANAGER_X" }, "admin")).not.toContain("/daily-ops");
  });

  it("every nav entry points at a route the user may open", () => {
    for (const user of [superAdmin, manager, employee, designer, finance]) {
      for (const mode of ["admin", "employee"] as const) {
        for (const p of navPaths(user, mode)) expect(canAccessRoute(user, route(p), ON)).toBe(true);
      }
    }
  });

  it("drops groups that end up empty", () => {
    const groups = buildNav(employee, "employee", ON);
    expect(groups.find((g) => g.id === "configuration")).toBeUndefined();
    expect(groups.find((g) => g.id === "account")?.items.length).toBe(2);
    // a user with no finance module and no `reports` module sees no Finance group at all
    const noFinance = buildNav({ systemRole: "X", allowedModules: ["tasks"] }, "employee", ON);
    expect(noFinance.find((g) => g.id === "finance")).toBeUndefined();
    expect(groups.map((g) => g.id)[0]).toBe("overview");
  });
});
