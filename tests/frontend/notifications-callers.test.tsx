// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotificationsPopover } from "@/components/common/NotificationsPopover";
import { useEmployeeDashboardData } from "@/components/dashboard/employee/use-employee-dashboard-data";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "u1", systemRole: "EMPLOYEE", allowedModules: [] }, token: "t" }) }));
vi.mock("@/lib/auth-session", async (orig) => ({ ...(await orig<object>()), getAuthToken: () => "t" }));

const stub = () => {
  const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ notifications: [], unreadCount: 4 }), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  return () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/api/notifications"));
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("new: the bell polls without the total and still shows the unread count", async () => {
  const urls = stub();
  render(<NotificationsPopover />);
  await screen.findByRole("button", { name: "Notifications, 4 unread" });
  expect(urls()).toEqual(["/api/notifications?limit=25&withTotal=false"]);
});

it("new: the employee dashboard asks for the unread count without the total", async () => {
  const urls = stub();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useEmployeeDashboardData("u1", { tasks: false, invoices: false, quotations: false, purchaseOrders: false }), { wrapper });
  await waitFor(() => expect(result.current.unreadNotifications.data?.unreadCount).toBe(4));
  expect(urls()).toEqual(["/api/notifications?limit=1&withTotal=false"]);
});
