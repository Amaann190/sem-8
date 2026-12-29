// @vitest-environment jsdom
// The Daily Ops screen filters the live data itself: only a new date asks the server again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { filterLiveData } from "../../artifacts/agency-os/src/components/daily-ops/filter-live";
import type { ClientMetric, EmployeeMetric, LiveData } from "../../artifacts/agency-os/src/components/daily-ops/types";
import DailyOpsPage from "../../artifacts/agency-os/src/pages/daily-ops";

vi.mock("@/components/common/confirm-dialog", () => ({ useConfirm: () => async () => true }));

const employee = (employeeId: string, department: string | null): EmployeeMetric => ({
  employeeId, employeeName: `Name ${employeeId}`, department, completedByEmployeeToday: 0, inProgress: 0, pending: 0, overdue: 0, blocked: 0, awaitingApproval: 0,
});
const client = (clientId: string): ClientMetric => ({
  clientId, clientName: `Client ${clientId}`, activeProjects: 0, completedToday: 0, remainingTasks: 0, overdueDeliverables: 0, pendingApprovals: 0, contentPublished: 0, contentTotal: 0,
});
const data: LiveData = {
  agencyMetrics: { completedToday: 41 },
  employeeMetrics: [employee("e1", "Design"), employee("e2", "design"), employee("e3", "Design Ops"), employee("e4", null)],
  clientMetrics: [client("c1"), client("c2")],
  sourceMetadata: { tasksWithoutEventHistory: 0 },
};
const none = { employeeId: "", department: "", clientId: "" };
const ids = (d: LiveData) => [d.employeeMetrics?.map((e) => e.employeeId), d.clientMetrics?.map((c) => c.clientId)];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("filterLiveData", () => {
  it("new: no filter keeps everything", () => {
    expect(filterLiveData(data, none)).toEqual(data);
  });

  it("new: the department is the whole name in any letter case", () => {
    expect(ids(filterLiveData(data, { ...none, department: "DESIGN" }))).toEqual([["e1", "e2"], ["c1", "c2"]]);
    expect(ids(filterLiveData(data, { ...none, department: "des" }))[0]).toEqual([]);
  });

  it("new: employee and department both apply; the client only narrows the client table", () => {
    expect(ids(filterLiveData(data, { ...none, employeeId: "e4" }))).toEqual([["e4"], ["c1", "c2"]]);
    expect(ids(filterLiveData(data, { ...none, employeeId: "e3", department: "design" }))[0]).toEqual([]);
    expect(ids(filterLiveData(data, { ...none, clientId: "c2" }))).toEqual([["e1", "e2", "e3", "e4"], ["c2"]]);
  });

  it("new: agency figures and the loaded data are left alone, and missing lists stay missing", () => {
    const copy = structuredClone(data);
    const shown = filterLiveData(data, { employeeId: "e1", department: "design", clientId: "c1" });
    expect(shown.agencyMetrics).toBe(data.agencyMetrics);
    expect(shown.sourceMetadata).toBe(data.sourceMetadata);
    expect(data).toEqual(copy);
    expect(filterLiveData({}, { employeeId: "e1", department: "x", clientId: "c1" })).toEqual({});
  });
});

describe("Daily Ops page", () => {
  it("new: filters without a new request, keeps the pickers full, and asks again only for a new date", async () => {
    const live: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/daily-ops/live")) live.push(url);
      const body = url.startsWith("/api/daily-ops/live") ? data : url.startsWith("/api/daily-ops/settings") ? {} : [];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(createElement(QueryClientProvider, { client: queryClient }, createElement(DailyOpsPage)));

    const [employees, clients] = await waitFor(() => {
      const tables = screen.getAllByRole("table");
      expect(within(tables[0]).getByText("Name e1")).toBeTruthy();
      return tables;
    });
    const picker = (label: string) => screen.getByLabelText<HTMLSelectElement>(label);
    fireEvent.change(picker("Employee"), { target: { value: "e2" } });
    fireEvent.change(picker("Client"), { target: { value: "c2" } });
    expect(within(employees).getAllByRole("row")).toHaveLength(2); // heading and one person
    expect(within(employees).getByText("Name e2")).toBeTruthy();
    expect(within(clients).queryByText("Client c1")).toBeNull();
    expect(within(clients).getByText("Client c2")).toBeTruthy();
    expect(screen.getByText("41")).toBeTruthy();
    expect(picker("Employee").options).toHaveLength(5);
    expect(picker("Client").options).toHaveLength(3);

    fireEvent.change(picker("Employee"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Department"), { target: { value: " DESIGN " } });
    await waitFor(() => expect(within(employees).getAllByRole("row")).toHaveLength(3));
    expect(live).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Reporting Date (IST)"), { target: { value: "2037-06-17" } });
    await waitFor(() => expect(live).toHaveLength(2));
    expect(live[0]).toMatch(/^\/api\/daily-ops\/live\?reportingDate=\d{4}-\d{2}-\d{2}$/);
    expect(live[1]).toBe("/api/daily-ops/live?reportingDate=2037-06-17");
  });
});
