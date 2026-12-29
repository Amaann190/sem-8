// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SetupChecklist } from "../../artifacts/agency-os/src/components/dashboard/admin/setup-checklist";
import { SETUP_STEPS } from "../../artifacts/agency-os/src/components/dashboard/admin/setup-checklist-steps";
import { matchRoute } from "../../artifacts/agency-os/src/lib/route-registry";
import DashboardPage from "../../artifacts/agency-os/src/pages/dashboard";

const auth = vi.hoisted(() => ({ user: undefined as { id: string; name: string; systemRole: string; allowedModules: string[] } | undefined }));
vi.mock("@/App", () => ({ useAuth: () => ({ user: auth.user, token: "t" }) }));
// The rest of the dashboard is not under test here.
vi.mock("@/components/dashboard/dashboard-admin-sections", () => {
  const none = () => null;
  return {
    DashboardSkeleton: none, BusinessSummaryCards: none, TasksInReviewAdminSection: none, RevenueAndOperationsSection: none,
    PipelineAndHealthSection: none, MonthOverviewAndInsightsSection: none, DeadlinesAndContentSection: none,
  };
});
vi.mock("@/components/dashboard/employee-dashboard", () => ({ EmployeeDashboard: () => <p>Employee view</p> }));

const IDS = ["company", "team", "salary", "holidays", "client", "quotation"];
const status = (...done: string[]) => ({
  steps: IDS.map((id) => ({ id, done: done.includes(id) })),
  doneCount: done.length,
  total: IDS.length,
  complete: done.length === IDS.length,
});
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
const stubFetch = (respond: (url: string) => Response) => {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => respond(String(url)));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const show = (node: React.ReactNode, client = newClient()) => ({ client, ...render(<QueryClientProvider client={client}>{node}</QueryClientProvider>) });
const settled = (client: QueryClient, want: "success" | "error") =>
  waitFor(() => expect(client.getQueryState(["dashboard", "setup"])?.status).toBe(want));

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("SetupChecklist", () => {
  it("counts the done steps and links only the open ones", async () => {
    const fetchMock = stubFetch(() => json(status("team", "client")));
    show(<SetupChecklist userId="u1" />);
    await screen.findByRole("heading", { name: "Set up your agency" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/dashboard/setup");
    expect(screen.getByText("2 of 6 done")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "Setup progress" });
    expect(bar.getAttribute("aria-valuenow")).toBe("33");
    expect(bar.getAttribute("aria-valuetext")).toBe("2 of 6 done");

    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((li) => within(li).queryByRole("link")?.getAttribute("href") ?? null)).toEqual([
      "/settings?tab=company", null, "/payroll", "/settings?tab=general", null, "/quotations",
    ]);
    expect(items[1].textContent).toBe("Done: Add your team");
    expect(items[0].textContent).not.toContain("Done");
  });

  it("links the team and client steps while they are open, and says what each step needs", async () => {
    stubFetch(() => json(status()));
    show(<SetupChecklist userId="u1" />);
    expect((await screen.findByRole("link", { name: /Add your team/ })).getAttribute("href")).toBe("/users");
    expect(screen.getByRole("link", { name: /Add your first client/ }).getAttribute("href")).toBe("/clients");
    expect(screen.getByRole("link", { name: /company details/ }).textContent).toMatch(/legal name and state.*GSTIN if you are registered.*invoices/);
    expect(screen.getByRole("link", { name: /salary/ }).textContent).toContain("Pay details");
    expect(screen.getByRole("link", { name: /festivals/ }).textContent).toMatch(/national holidays are already in.*working days/);
  });

  it("points every step at a page that exists", () => {
    expect(Object.keys(SETUP_STEPS)).toEqual(IDS);
    for (const { href } of Object.values(SETUP_STEPS)) expect(matchRoute(href)?.entry.path).toBe(href.split("?")[0]);
  });

  it("shows nothing when setup is complete", async () => {
    stubFetch(() => json(status(...IDS)));
    const { client, container } = show(<SetupChecklist userId="u1" />);
    await settled(client, "success");
    expect(container.innerHTML).toBe("");
  });

  it.each([500, 403])("shows nothing on a %i answer", async (code) => {
    stubFetch(() => json({ error: { message: "No" } }, code));
    const { client, container } = show(<SetupChecklist userId="u1" />);
    await settled(client, "error");
    expect(container.innerHTML).toBe("");
  });

  it("shows nothing while the answer is on its way", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    expect(show(<SetupChecklist userId="u1" />).container.innerHTML).toBe("");
  });

  it("ignores steps it does not know", async () => {
    const known = status("team");
    stubFetch(() => json({ ...known, total: 8, steps: [...known.steps, { id: "moon", done: false }, { id: "toString", done: false }] }));
    show(<SetupChecklist userId="u1" />);
    expect(await screen.findByText("1 of 6 done")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("asks again each time the dashboard opens, so a finished step is ticked", async () => {
    let now = status();
    stubFetch(() => json(now));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    const first = show(<SetupChecklist userId="u1" />, client);
    await screen.findByText("0 of 6 done");
    first.unmount();
    now = status("company");
    show(<SetupChecklist userId="u1" />, client);
    expect(await screen.findByText("1 of 6 done")).toBeTruthy();
  });

  it("stays hidden for that user after Hide, and Show brings it back", async () => {
    stubFetch(() => json(status("team")));
    const first = show(<SetupChecklist userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Hide setup checklist" }));
    expect(screen.queryByText("Set up your agency")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show setup checklist (1 of 6)" }));
    first.unmount();

    const other = show(<SetupChecklist userId="u2" />);
    expect(await screen.findByText("Set up your agency")).toBeTruthy();
    other.unmount();

    const again = show(<SetupChecklist userId="u1" />);
    const showButton = await screen.findByRole("button", { name: "Show setup checklist (1 of 6)" });
    expect(screen.queryByText("Set up your agency")).toBeNull();
    fireEvent.click(showButton);
    expect(screen.getByText("Set up your agency")).toBeTruthy();
    again.unmount();

    show(<SetupChecklist userId="u1" />);
    expect(await screen.findByText("Set up your agency")).toBeTruthy();
  });

  it("still hides and shows when the browser blocks storage", async () => {
    const blocked = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    stubFetch(() => json(status()));
    show(<SetupChecklist userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Hide setup checklist" }));
    fireEvent.click(screen.getByRole("button", { name: "Show setup checklist (0 of 6)" }));
    expect(screen.getByText("Set up your agency")).toBeTruthy();
  });
});

describe("DashboardPage", () => {
  const respond = (setup: () => Response) => (url: string) => {
    if (url.includes("/dashboard/setup")) return setup();
    return json(url.includes("/dashboard/stats") ? { outstandingRevenue: 0 } : []);
  };

  it("shows the card to a Super Admin, above the figures", async () => {
    auth.user = { id: "u1", name: "Asha Rao", systemRole: "SUPER_ADMIN", allowedModules: [] };
    stubFetch(respond(() => json(status())));
    show(<DashboardPage />);
    const card = await screen.findByText("Set up your agency");
    expect(card.compareDocumentPosition(screen.getByText("Revenue Collected")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("still shows the figures when the setup request fails", async () => {
    auth.user = { id: "u1", name: "Asha Rao", systemRole: "SUPER_ADMIN", allowedModules: [] };
    stubFetch(respond(() => json({ error: "broken" }, 500)));
    const { client } = show(<DashboardPage />);
    expect(await screen.findByText("Revenue Collected")).toBeTruthy();
    await settled(client, "error");
    expect(screen.queryByText("Set up your agency")).toBeNull();
    expect(screen.getByText("Revenue Collected")).toBeTruthy();
  });

  it("does not ask for or show it to anyone else", async () => {
    auth.user = { id: "u2", name: "Ravi", systemRole: "MANAGER", allowedModules: [] };
    const fetchMock = stubFetch(respond(() => json(status())));
    show(<DashboardPage />);
    expect(await screen.findByText("Employee view")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/dashboard/setup"))).toBe(false);
  });
});
