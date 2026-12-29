// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { PortalLinkCard } from "../../artifacts/agency-os/src/components/clients/portal-link-card";
import { AgeingPanel } from "../../artifacts/agency-os/src/components/invoices/ageing-panel";
import { EmployeeDashboard } from "../../artifacts/agency-os/src/components/dashboard/employee-dashboard";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Asha Rao", systemRole: "EMPLOYEE", allowedModules: ["leaves"] } }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfirmProvider>{node}</ConfirmProvider>
  </QueryClientProvider>
);
const stubFetch = (respond: () => Response) => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => respond());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("PortalLinkCard", () => {
  const client = { id: "c1", portalToken: "tok", portalTokenExpiresAt: "2099-01-01T00:00:00.000Z" } as any;

  it("asks first, then turns the link off", async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 204 }));
    render(wrap(<PortalLinkCard client={client} />));
    fireEvent.click(screen.getByRole("button", { name: "Turn off link" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("stops working at once");
    expect(dialog.textContent).toContain("A shared content calendar link is separate and keeps working; disable it under Share on the Content page.");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off link" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/clients/c1/portal-token");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("DELETE");
  });

  it("offers only Create when there is no link", () => {
    render(wrap(<PortalLinkCard client={{ id: "c1", portalToken: null } as any} />));
    expect(screen.getByRole("button", { name: "Create link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off link" })).toBeNull();
  });
});

describe("AgeingPanel", () => {
  const amounts = { invoiceCount: 1, notDue: 0, days1to30: 1234.5, days31to60: 0, days61to90: 0, over90: 0, overdue: 1234.5, outstanding: 1234.5 };
  const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });

  it("shows a row per client and a total, and selects a client", async () => {
    stubFetch(json({ asOf: "2026-12-29", clients: [{ clientId: "c1", clientName: "Asha Foods", ...amounts }], totals: amounts, otherCurrencies: ["USD"] }));
    const onSelect = vi.fn();
    render(wrap(<AgeingPanel selectedClient={null} onSelectClient={onSelect} />));
    fireEvent.click(await screen.findByRole("button", { name: "Asha Foods" }));
    expect(onSelect).toHaveBeenCalledWith({ id: "c1", name: "Asha Foods" });
    expect(within(screen.getByText("Total").closest("tr")!).getAllByText("₹1,234.50")).toHaveLength(3);
    expect(screen.getByText(/Includes invoices in USD/)).toBeTruthy();
  });

  it("says when due dates cannot be read, and only then", async () => {
    const answer = { asOf: "2026-12-29", clients: [{ clientId: "c1", clientName: "Asha Foods", ...amounts }], totals: amounts, otherCurrencies: [] };
    stubFetch(json({ ...answer, unreadableDueDates: { invoiceCount: 2, amount: 154 } }));
    render(wrap(<AgeingPanel selectedClient={null} onSelectClient={() => {}} />));
    expect((await screen.findByText(/cannot be read/)).textContent).toContain("2 invoices (₹154.00) have a due date that cannot be read and are counted as not yet due.");
    cleanup();
    stubFetch(json({ ...answer, unreadableDueDates: { invoiceCount: 0, amount: 0 } }));
    render(wrap(<AgeingPanel selectedClient={null} onSelectClient={() => {}} />));
    await screen.findByText("Asha Foods");
    expect(screen.queryByText(/cannot be read/)).toBeNull();
  });

  it("has an empty state", async () => {
    stubFetch(json({ asOf: "2026-12-29", clients: [], totals: { ...amounts, invoiceCount: 0 }, otherCurrencies: [] }));
    render(wrap(<AgeingPanel selectedClient={null} onSelectClient={() => {}} />));
    expect(await screen.findByText(/No unpaid invoices/)).toBeTruthy();
  });
});

describe("the Leave card on the employee dashboard", () => {
  it("counts a request that a worked day split in two once", async () => {
    const half = { userId: "me", type: "CASUAL", reason: null, status: "APPROVED", createdAt: "2031-03-01T05:00:00.000Z", reviewedAt: "2031-03-02T05:00:00.000Z" };
    const rows = [
      { ...half, id: "l1", startDate: "2031-03-11", endDate: "2031-03-11" },
      { ...half, id: "l2", startDate: "2031-03-13", endDate: "2031-03-13" },
      { ...half, id: "l3", startDate: "2031-03-20", endDate: "2031-03-20", createdAt: "2031-03-03T05:00:00.000Z" },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(String(url).startsWith("/api/leaves") ? rows : []), { status: 200 })));
    render(wrap(<EmployeeDashboard stats={{}} refetchStats={() => {}} greeting="Hello" todayStr="Today" navigate={() => {}} />));
    const card = (await screen.findByText("Leave Status")).closest(".cursor-pointer") as HTMLElement;
    await waitFor(() => expect(within(card).getByText("Approved").parentElement!.textContent).toBe("2Approved"));
  });
});
