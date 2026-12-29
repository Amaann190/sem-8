// @vitest-environment jsdom
// The correction dialog and list, the check-in note on a leave day, and cancel / cut short, against a stubbed API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { CorrectionDialog } from "../../artifacts/agency-os/src/components/attendance/correction-dialog";
import { CorrectionsPanel } from "../../artifacts/agency-os/src/components/attendance/corrections-panel";
import { ShiftCard } from "../../artifacts/agency-os/src/components/attendance/shift-card";
import { ApprovedLeaves } from "../../artifacts/agency-os/src/components/leaves/approved-leaves";
import { addDaysToDateString, todayIST } from "../../artifacts/agency-os/src/lib/ist";

type Handler = (method: string, url: string, body: any) => { status?: number; body?: unknown };
let handler: Handler;
const writes: Array<{ url: string; body: any }> = [];

beforeEach(() => {
  writes.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : String(input.url ?? input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push({ url, body });
    const res = handler(method, url, body);
    return new Response(JSON.stringify(res.body ?? {}), { status: res.status ?? 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider>{node}</ConfirmProvider>
    </QueryClientProvider>,
  );
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("correction dialog", () => {
  it("needs a reason, then sends the request and closes", async () => {
    handler = () => ({ status: 201, body: {} });
    const onClose = vi.fn();
    wrap(<CorrectionDialog target={{ mode: "request", date: "2026-12-01" }} onClose={onClose} />);
    type("Check-in time", "09:05");
    click("Send request");
    expect((await screen.findByRole("alert")).textContent).toMatch(/reason/);
    type("Reason", "Client shoot");
    click("Send request");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{ url: "/api/attendance/corrections", body: { date: "2026-12-01", reason: "Client shoot", checkIn: "09:05" } }]);
  });

  it("shows the server's refusal and stays open", async () => {
    handler = () => ({ status: 409, body: { error: { code: "PAYROLL_FINALIZED", message: "Payroll for 2026-11 is finalized." } } });
    const onClose = vi.fn();
    wrap(<CorrectionDialog target={{ mode: "direct", date: "2026-11-03", userId: "u2", userName: "Asha" }} onClose={onClose} />);
    type("Check-in time", "09:05");
    type("Reason", "Client shoot");
    click("Correct day");
    expect((await screen.findByRole("alert")).textContent).toBe("Payroll for 2026-11 is finalized.");
    expect(writes[0]).toMatchObject({ url: "/api/attendance/corrections/direct", body: { userId: "u2" } });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("corrections list", () => {
  const row = {
    id: "c1", userId: "u2", userName: "Asha", date: "2026-12-01", requestedCheckInAt: "2026-12-01T03:35:00.000Z", requestedCheckOutAt: null, requestedStatus: null,
    reason: "Client shoot", requestedBy: "u2", status: "PENDING", decidedByName: null, decisionNote: null, before: null,
    current: { status: "ON_LEAVE", checkInAt: null, checkOutAt: null, isLate: false, overtimeMin: 0, overtimeStatus: null },
    preview: {
      blocked: null, overtimeReview: null, returnedLeave: { type: "CASUAL", date: "2026-12-01", daysReturned: 1 },
      after: { status: "PRESENT", checkInAt: "2026-12-01T03:35:00.000Z", checkOutAt: null, isLate: false, overtimeMin: 0, overtimeStatus: null },
    },
  };

  it("lets a manager decide with a note, but not on their own request", async () => {
    handler = (method) => (method === "GET" ? { body: [row, { ...row, id: "c2", userId: "me", userName: "Me" }] } : { body: {} });
    wrap(<CorrectionsPanel currentUserId="me" canDecide />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(screen.getByText("Needs another manager")).toBeTruthy();
    expect(await screen.findByText(/The day changes to: Present, in 09:05\. .*that leave day is cancelled and the day goes back to the balance/)).toBeTruthy();
    type("Note (optional)", "Seen on site");
    fireEvent.click(screen.getAllByRole("button", { name: "Approve" }).at(-1)!);
    await waitFor(() => expect(writes).toEqual([{ url: "/api/attendance/corrections/c1/approve", body: { note: "Seen on site" } }]));
  });

  it("shows an employee the state of their requests without buttons", async () => {
    handler = () => ({ body: [{ ...row, userId: "me" }] });
    wrap(<CorrectionsPanel currentUserId="me" canDecide={false} />);
    expect(await screen.findByText("Pending")).toBeTruthy();
    expect(screen.getByText("in 09:05")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("check-in on a day of leave", () => {
  it("says what happens and checks in only after a confirm", async () => {
    handler = (method) => (method === "GET"
      ? { body: { checkedIn: false, leaveToday: { type: "CASUAL", returnsToBalance: true, checkInCountsAs: "HALF_DAY" } } }
      : { body: {} });
    wrap(<ShiftCard userName="Asha" />);
    expect((await screen.findByTestId("leave-today-note")).textContent).toMatch(/approved casual leave.*goes back to your balance.*half day/);
    fireEvent.click(screen.getByTestId("check-in-btn"));
    expect(writes).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "Check in" }));
    await waitFor(() => expect(writes.map((w) => w.url)).toEqual(["/api/attendance/check-in"]));
  });
});

describe("approved leave", () => {
  it("cancels after saying how many days go back, and cuts short to a new last day", async () => {
    const start = addDaysToDateString(todayIST(), 5);
    const end = addDaysToDateString(start, 4);
    handler = (method, url) => {
      if (url.includes("/unused")) return { body: { days: 3, daysReturned: 3, includesToday: false, whole: !url.includes("lastDay") } };
      if (method === "GET") return { body: [{ id: "l1", userId: "u2", userName: "Asha", type: "CASUAL", startDate: start, endDate: end, daysCharged: 3 }, { id: "l2", userId: "me", type: "CASUAL", startDate: start, endDate: end }] };
      return { body: {} };
    };
    wrap(<ApprovedLeaves currentUserId="me" />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel leave" })); // one row: one's own leave is not listed
    expect(await screen.findByText(/3 days will go back to the leave balance/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel leave" }).at(-1)!);
    await waitFor(() => expect(writes).toEqual([{ url: "/api/leaves/l1/cancel", body: {} }]));

    await waitFor(() => expect((screen.getByRole("button", { name: "Cut short" }) as HTMLButtonElement).disabled).toBe(false));
    click("Cut short");
    fireEvent.change(await screen.findByLabelText("New last day of leave"), { target: { value: start } });
    click("Continue");
    await screen.findByText(/days before that stay taken/);
    fireEvent.click(screen.getAllByRole("button", { name: "Cut short" }).at(-1)!);
    await waitFor(() => expect(writes[1]).toEqual({ url: "/api/leaves/l1/cut-short", body: { lastDay: start } }));
  });
});
