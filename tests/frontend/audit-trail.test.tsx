// @vitest-environment jsdom
// The Audit Trail tab: names, and old and new values of a change.
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UserAccessManagement } from "../../artifacts/agency-os/src/components/UserAccessManagement";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", systemRole: "SUPER_ADMIN" } }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const base = {
  id: "a1", adminUserId: "x", adminUserName: "Hari", targetUserId: "y", targetUserName: "Asha", action: "PAY_DETAILS_UPDATED",
  permissionsAdded: [], permissionsRemoved: [], reason: "Pay details updated", createdAt: "2031-03-12T04:00:00.000Z",
};

/** Opens the tab with one audit row and returns that row's text. */
async function show(row: Record<string, unknown>, details: unknown): Promise<string> {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    new Response(JSON.stringify(String(url).includes("audit-logs") ? [{ ...base, ...row, details: details === null ? null : JSON.stringify(details) }] : []), {
      status: 200, headers: { "Content-Type": "application/json" },
    })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UserAccessManagement />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: /Audit Trail/ }));
  const cell = await screen.findByText(String(row.action ?? base.action));
  return cell.closest("tr")!.textContent!;
}

describe("audit trail", () => {
  it("shows old and new pay values when the server sends them", async () => {
    const text = await show({}, {
      changedFields: ["monthlySalary", "bankAccountNo"],
      before: { monthlySalary: 40000, bankAccountNo: null },
      after: { monthlySalary: 60000, bankAccountNo: "••••7899" },
    });
    expect(text).toContain("Monthly salary: 40000 → 60000");
    expect(text).toContain("Bank account: none → ••••7899");
  });

  it("shows only the field name when the values were held back", async () => {
    const text = await show({}, { changedFields: ["monthlySalary"] });
    expect(text).toContain("Changed: Monthly salary");
    expect(text).not.toContain("→");
  });

  it("reads the role of an access change, and leaves modules to their own column", async () => {
    const text = await show({ action: "USER_ACCESS_UPDATED" }, {
      changedFields: ["systemRole", "isActive", "allowedModules"],
      before: { role: "EDITOR", isActive: true, allowedModules: ["tasks"] },
      after: { role: "MANAGER", isActive: false, allowedModules: [] },
    });
    expect(text).toContain("Role: EDITOR → MANAGER");
    expect(text).toContain("Active: yes → no");
    expect(text).toContain("Changed: Modules");
  });

  it("never calls an unnamed person an admin", async () => {
    const text = await show({ action: "LEAVE_DAY_WORKED", adminUserName: null, targetUserName: null, reason: null }, null);
    expect(text).toContain("UnknownUnknown");
    expect(screen.queryByText("Admin User")).toBeNull();
    expect(screen.getByText("Done By")).toBeTruthy();
  });
});
