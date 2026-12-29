// @vitest-environment jsdom
// Leaves: the page (tabs, withdraw, decide) and ending approved leave, against a stubbed API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { ApprovedLeaves } from "../../artifacts/agency-os/src/components/leaves/approved-leaves";
import LeavesPage from "../../artifacts/agency-os/src/pages/leaves";
import { addDaysToDateString, todayIST } from "../../artifacts/agency-os/src/lib/ist";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Me", systemRole: "HR" } }) }));

type Answer = { status?: number; body?: unknown };
let handler: (method: string, url: string, body: any) => Answer;
const calls: Array<{ method: string; url: string; body: any }> = [];
const writes = () => calls.filter((c) => c.method !== "GET").map(({ url, body }) => ({ url, body }));

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : String(input.url ?? input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const res = handler(method, url, body);
    return new Response(JSON.stringify(res.body ?? {}), { status: res.status ?? 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (node: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })}>
    <ConfirmProvider>{node}</ConfirmProvider>
  </QueryClientProvider>,
);
const question = () => screen.findByRole("alertdialog");
const dialogButton = async (name: string) => fireEvent.click(within(await question()).getByRole("button", { name }));
const conflict = (message: string): Answer => ({ status: 409, body: { error: { code: "CONFLICT", message } } });
const pause = () => new Promise((r) => setTimeout(r, 50));

const today = todayIST();
const tomorrow = addDaysToDateString(today, 1);
const leave = { id: "l1", userId: "u2", userName: "Asha", type: "CASUAL", startDate: today, endDate: tomorrow, daysCharged: 2, status: "APPROVED" };
const both = { from: today, days: 2, daysReturned: 2, whole: true, includesToday: true };

describe("ending approved leave", () => {
  const approved = (row: object, unused: Answer, write: Answer = { body: {} }) => {
    let ended = false;
    handler = (method, url) => {
      if (url.includes("/unused")) { if (unused.status) ended = true; return unused; }
      if (method !== "GET") { ended = true; return write; }
      return { body: ended ? [] : [row] };
    };
    show(<ApprovedLeaves currentUserId="me" />);
  };
  const cancelLeave = async () => fireEvent.click(await screen.findByRole("button", { name: "Cancel leave" }));

  it("says what including today means for pay, how to keep it, and sends the reason", async () => {
    approved(leave, { body: both });
    await cancelLeave();
    const text = (await question()).textContent;
    expect(text).toMatch(/2 days will go back to the leave balance\. Today is included: unless Asha checks in, today counts as absent, without pay/);
    expect(text).toMatch(/To keep today as leave, choose "Keep leave", then "Cut short" with today as the last day/);
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: " Urgent shoot " } });
    await dialogButton("Cancel leave");
    await waitFor(() => expect(writes()).toEqual([{ url: "/api/leaves/l1/cancel", body: { reason: "Urgent shoot" } }]));
  });

  it("does not name Cut short when the leave ends today, and says nothing about today for later leave", async () => {
    approved({ ...leave, endDate: today }, { body: { ...both, days: 1, daysReturned: 1 } });
    await cancelLeave();
    expect((await question()).textContent).toMatch(/To keep today as leave, choose "Keep leave"\./);
    cleanup();
    approved({ ...leave, startDate: tomorrow }, { body: { ...both, from: tomorrow, includesToday: false } });
    await cancelLeave();
    expect((await question()).textContent).not.toMatch(/[Tt]oday/);
  });

  it("sends the reason with a new last day", async () => {
    approved(leave, { body: { ...both, days: 1, daysReturned: 1, whole: false, includesToday: false } });
    fireEvent.click(await screen.findByRole("button", { name: "Cut short" }));
    fireEvent.change(await screen.findByLabelText("New last day of leave"), { target: { value: today } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await question();
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "Back early" } });
    await dialogButton("Cut short");
    await waitFor(() => expect(writes()).toEqual([{ url: "/api/leaves/l1/cut-short", body: { lastDay: today, reason: "Back early" } }]));
  });

  it("cancels a leave without working days, and does not promise days that were never charged", async () => {
    approved(leave, { body: { ...both, days: 0, daysReturned: 0, includesToday: false } });
    await cancelLeave();
    expect((await question()).textContent).toMatch(/no working day left in this leave/);
    await dialogButton("Cancel leave");
    await waitFor(() => expect(writes()).toHaveLength(1));
    cleanup();
    approved(leave, { body: { ...both, daysReturned: 0, includesToday: false } });
    await cancelLeave();
    // No reason is given: a removed day may have been charged and now pay for a day that stays leave.
    expect((await question()).textContent).toMatch(/2 days of leave will be removed\. Nothing goes back to the leave balance\./);
  });

  it("loads the list again after a refusal of the count or of the change, but not after Keep leave", async () => {
    approved(leave, conflict("This leave is over"));
    await cancelLeave();
    expect(await screen.findByText("Nobody has current or coming leave.")).toBeTruthy();
    cleanup();
    approved(leave, { body: both }, conflict("This leave is over"));
    await cancelLeave();
    await dialogButton("Cancel leave");
    expect(await screen.findByText("Nobody has current or coming leave.")).toBeTruthy();
    cleanup();
    approved(leave, { body: both });
    await cancelLeave();
    const before = calls.length;
    await dialogButton("Keep leave");
    await pause();
    expect(calls).toHaveLength(before);
  });
});

describe("leaves page", () => {
  const pending = { ...leave, status: "PENDING", daysCharged: null };
  const page = (canApprove: boolean, mine: () => unknown[], waiting: () => unknown[] = () => [], write: () => Answer = () => ({ body: {} })) => {
    handler = (method, url) => {
      if (method !== "GET") return write();
      if (url.includes("/balance")) return { body: { canApprove, casualTotal: 12, casualUsed: 0, sickTotal: 6, sickUsed: 0, earnedTotal: 6, earnedUsed: 0 } };
      if (url.includes("status=PENDING")) return { body: waiting() };
      return { body: url.includes("status=APPROVED") ? [] : mine() };
    };
    show(<LeavesPage />);
  };

  it.each([true, false])("shows Approved Leave only to people who approve leave (%s)", async (canApprove) => {
    page(canApprove, () => []);
    await screen.findByText("No leave requests found");
    await screen.findByText("Casual Leave"); // the balance has been read
    expect(screen.queryByRole("tab", { name: "Approved Leave" }) !== null).toBe(canApprove);
  });

  it("withdraws one's own request after a confirm and reads the list again, also after a refusal", async () => {
    let sent = false;
    page(false, () => [{ ...pending, userId: "me", status: sent ? "APPROVED" : "PENDING" }], undefined, () => { sent = true; return conflict("This leave is already approved."); });
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
    expect((await question()).textContent).toMatch(/Nothing is taken from your balance/);
    expect(writes()).toEqual([]);
    await dialogButton("Withdraw");
    expect(await screen.findByText("Approved")).toBeTruthy();
    expect(writes().map((w) => w.url)).toEqual(["/api/leaves/l1/withdraw"]);
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  it("drops a request that was withdrawn meanwhile when approving it is refused", async () => {
    let sent = false;
    page(true, () => [], () => (sent ? [] : [pending]), () => { sent = true; return conflict("Leave request has already been cancelled"); });
    const tab = await screen.findByTestId("approvals-tab");
    fireEvent.mouseDown(tab);
    fireEvent.click(tab);
    fireEvent.click(await screen.findByTestId("approve-leave-l1"));
    expect(await screen.findByText("No pending leave requests to review.")).toBeTruthy();
  });
});
