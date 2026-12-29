// @vitest-environment jsdom
// Attendance: the check-in question, the corrections list and dialog, and the page itself, against a stubbed API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { CorrectionDialog } from "../../artifacts/agency-os/src/components/attendance/correction-dialog";
import { CorrectionsPanel } from "../../artifacts/agency-os/src/components/attendance/corrections-panel";
import { AttendanceHistoryTable } from "../../artifacts/agency-os/src/components/attendance/history-table";
import { ShiftCard } from "../../artifacts/agency-os/src/components/attendance/shift-card";
import AttendancePage from "../../artifacts/agency-os/src/pages/attendance";
import { canOpenPath, notificationTarget } from "../../artifacts/agency-os/src/lib/route-registry";

// A device that is not set to India time.
vi.hoisted(() => { process.env.TZ = "America/New_York"; });
vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Me", systemRole: "EMPLOYEE" } }) }));

type Answer = { status?: number; body?: unknown };
type Handler = (method: string, url: string, body: any) => Answer | Promise<Answer>;
let handler: Handler;
const calls: Array<{ method: string; url: string; body: any }> = [];
const writes = () => calls.filter((c) => c.method !== "GET").map(({ url, body }) => ({ url, body }));
const reads = (part: string) => calls.filter((c) => c.method === "GET" && c.url.includes(part));
const toasted = { success: vi.spyOn(toast, "success"), error: vi.spyOn(toast, "error"), info: vi.spyOn(toast, "info") };

beforeEach(() => {
  calls.length = 0;
  Object.values(toasted).forEach((s) => s.mockClear());
  window.history.replaceState(null, "", "/attendance");
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : String(input.url ?? input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const res = await handler(method, url, body);
    return new Response(JSON.stringify(res.body ?? {}), { status: res.status ?? 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tree = (node: React.ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })) => (
  <QueryClientProvider client={client}><ConfirmProvider>{node}</ConfirmProvider></QueryClientProvider>
);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const dialogButton = async (name: string) => fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name }));
const pause = () => new Promise((r) => setTimeout(r, 50));
const conflict = (message: string, code = "CONFLICT"): Answer => ({ status: 409, body: { error: { code, message } } });

describe("check-in while leave or the time of day changed", () => {
  const casual = { type: "CASUAL", returnsToBalance: true, checkInCountsAs: "PRESENT", locked: false };
  /** The first read answers `first`, every later one `then`. */
  const today = (first: unknown, then: unknown, checkIn: Answer = { body: {} }): Handler => {
    let read = 0;
    return (method) => (method === "GET" ? { body: { checkedIn: false, leaveToday: read++ === 0 ? first : then } } : checkIn);
  };

  it("names the half day and the lost pay from fresh data", async () => {
    handler = today(casual, { ...casual, checkInCountsAs: "HALF_DAY" }, { body: { status: "HALF_DAY", returnedLeave: { type: "CASUAL", daysReturned: 1 } } });
    render(tree(<ShiftCard userName="Asha" />));
    expect((await screen.findByTestId("leave-today-note")).textContent).not.toMatch(/half day/);
    fireEvent.click(screen.getByTestId("check-in-btn"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/half day, so half a day's pay is deducted\. If you stay on leave you lose no pay/);
    expect(writes()).toEqual([]);
    await dialogButton("Check in");
    await waitFor(() => expect(toasted.success).toHaveBeenCalledWith("Checked in. Today is no longer leave and counts as a half day. The day went back to your balance."));
  });

  it("asks when leave was approved after the page was opened", async () => {
    handler = today(null, casual);
    render(tree(<ShiftCard userName="Asha" />));
    fireEvent.click(await screen.findByTestId("check-in-btn"));
    expect((await screen.findByRole("alertdialog")).textContent).toMatch(/cancels today's leave/);
    expect(writes()).toEqual([]);
    await dialogButton("Stay on leave");
    await pause();
    expect(writes()).toEqual([]);
  });

  it("does not check in when today cannot be read, and checks in without a question on a normal day", async () => {
    let read = 0;
    handler = (method) => (method === "GET" && read++ === 1 ? { status: 500, body: { error: { message: "Down" } } } : { body: { checkedIn: false, leaveToday: null } });
    render(tree(<ShiftCard userName="Asha" />));
    fireEvent.click(await screen.findByTestId("check-in-btn"));
    await waitFor(() => expect(toasted.error).toHaveBeenCalled());
    expect(writes()).toEqual([]);
    fireEvent.click(await screen.findByTestId("check-in-btn"));
    await waitFor(() => expect(writes().map((w) => w.url)).toEqual(["/api/attendance/check-in"]));
  });

  it("does not talk about lost pay on unpaid leave", async () => {
    handler = today({ ...casual, type: "UNPAID", returnsToBalance: false, checkInCountsAs: "HALF_DAY" }, null);
    render(tree(<ShiftCard userName="Asha" />));
    const text = (await screen.findByTestId("leave-today-note")).textContent;
    expect(text).toMatch(/half of the day is paid/);
    expect(text).not.toMatch(/deducted|balance/);
  });

  it.each(["CASUAL", "UNPAID"])("says nothing about pay when the %s leave day is also a holiday", async (kind) => {
    const holiday = { ...casual, type: kind, returnsToBalance: kind === "CASUAL", checkInCountsAs: "HALF_DAY", workingDay: false };
    handler = today(holiday, holiday);
    render(tree(<ShiftCard userName="Asha" />));
    const note = (await screen.findByTestId("leave-today-note")).textContent;
    fireEvent.click(screen.getByTestId("check-in-btn"));
    const question = (await screen.findByRole("alertdialog")).textContent;
    for (const text of [note, question]) {
      expect(text).toMatch(/At this time of day it counts as a half day\./);
      expect(text).not.toMatch(/\bpay\b|is paid|deducted/);
    }
  });

  it("blocks check-in on a leave day of a finalized month and says who can help", async () => {
    handler = today({ ...casual, locked: true }, { ...casual, locked: true });
    render(tree(<ShiftCard userName="Asha" />));
    const text = (await screen.findByTestId("leave-today-note")).textContent;
    expect(text).toMatch(/Payroll for this month is finalized.*Super Admin/);
    expect(text).not.toMatch(/goes back/);
    fireEvent.click(screen.getByTestId("check-in-btn"));
    await waitFor(() => expect(toasted.error).toHaveBeenCalledWith(expect.stringMatching(/Payroll for this month is finalized.*Super Admin/)));
    await pause();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("checks in without a reload once the finalized month was reopened", async () => {
    handler = today({ ...casual, locked: true }, casual);
    render(tree(<ShiftCard userName="Asha" />));
    fireEvent.click(await screen.findByTestId("check-in-btn"));
    await dialogButton("Check in");
    await waitFor(() => expect(writes().map((w) => w.url)).toEqual(["/api/attendance/check-in"]));
    expect(toasted.error).not.toHaveBeenCalled();
  });
});

const day = (status: string, checkInAt: string | null, checkOutAt: string | null, more = {}) =>
  ({ status, checkInAt, checkOutAt, isLate: false, overtimeMin: 0, overtimeStatus: null, ...more });
const row = {
  id: "c1", userId: "u2", userName: "Asha", date: "2026-12-01", requestedCheckInAt: "2026-12-01T07:00:00.000Z", requestedCheckOutAt: "2026-12-01T15:00:00.000Z",
  requestedStatus: null, reason: "Client shoot", requestedBy: "u2", status: "PENDING", decidedByName: null, decisionNote: null, before: null,
  current: day("PRESENT", "2026-12-01T03:30:00.000Z", "2026-12-01T14:30:00.000Z", { overtimeMin: 120, overtimeStatus: "APPROVED" }),
  preview: {
    blocked: null as string | null, overtimeReview: "NEEDED", returnedLeave: null as unknown,
    after: day("HALF_DAY", "2026-12-01T07:00:00.000Z", "2026-12-01T15:00:00.000Z", { isLate: true, overtimeMin: 150, overtimeStatus: "PENDING" }) as unknown,
  },
};

describe("corrections list", () => {
  const list = (rows: unknown[], write: Answer = { body: {} }): Handler => (method) => (method === "GET" ? { body: rows } : write);

  it("tells the approver the new status and that approved overtime needs a new review, before and after", async () => {
    handler = list([row], { body: { after: row.preview.after, overtimeReview: "NEEDED", returnedLeave: null } });
    render(tree(<CorrectionsPanel currentUserId="me" canDecide />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect((await screen.findByRole("alertdialog")).textContent).toMatch(/Half day, in 12:30, out 20:30, marked late\. The approved overtime of that day needs a new review/);
    await dialogButton("Approve");
    await waitFor(() => expect(toasted.success).toHaveBeenCalledWith(
      "Correction approved. The day counts as a half day. The approved overtime of that day needs a new review before it is paid."));
  });

  it.each([
    ["UNPAID", 0, /cancelled and half the day is paid/],
    ["CASUAL", 0, /that leave day is cancelled\./],
  ])("does not promise a day back to the balance for %s leave with %i days returned", async (leave, daysReturned, text) => {
    handler = list([{ ...row, preview: { ...row.preview, overtimeReview: null, returnedLeave: { type: leave, daysReturned } } }]);
    render(tree(<CorrectionsPanel currentUserId="me" canDecide />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const shown = (await screen.findByRole("alertdialog")).textContent;
    expect(shown).toMatch(text);
    expect(shown).not.toMatch(/balance/);
  });

  it("offers only Reject, which needs a note, when approving would be refused", async () => {
    handler = list([{ ...row, preview: { blocked: "Payroll for 2026-12 is finalized.", after: null, overtimeReview: null, returnedLeave: null } }]);
    render(tree(<CorrectionsPanel currentUserId="me" canDecide />));
    expect(await screen.findByText(/Payroll for 2026-12 is finalized\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    click("Reject");
    const confirm = within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    type("Note", "Not on site");
    fireEvent.click(confirm);
    await waitFor(() => expect(writes()).toEqual([{ url: "/api/attendance/corrections/c1/reject", body: { note: "Not on site" } }]));
  });

  it("loads the list again after a refusal, so the decided row goes away", async () => {
    let decided = false;
    handler = (method) => {
      if (method === "GET") return { body: decided ? [] : [row] };
      decided = true;
      return conflict("Correction request has already been approved");
    };
    render(tree(<CorrectionsPanel currentUserId="me" canDecide />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await dialogButton("Approve");
    expect(await screen.findByText("No corrections for this filter.")).toBeTruthy();
    expect(toasted.error).toHaveBeenCalledWith("Correction request has already been approved");
  });

  it("does not ask about a request that was withdrawn meanwhile", async () => {
    let read = 0;
    handler = () => ({ body: read++ === 0 ? [row] : [] });
    render(tree(<CorrectionsPanel currentUserId="me" canDecide />));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(toasted.info).toHaveBeenCalledWith("This request is no longer waiting for a decision."));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it.each([[true, { body: {} }], [false, conflict("Correction request has already been rejected")]])(
    "lets people withdraw their own open request (approver: %s) and shows its new state", async (canDecide, answer) => {
      let sent = false;
      handler = (method) => {
        if (method !== "GET") { sent = true; return answer; }
        return { body: [{ ...row, userId: "me", status: sent ? "WITHDRAWN" : "PENDING", preview: null }] };
      };
      render(tree(<CorrectionsPanel currentUserId="me" canDecide={canDecide} />));
      fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
      expect(writes()).toEqual([]);
      await dialogButton("Withdraw");
      expect(await screen.findByText("Withdrawn")).toBeTruthy();
      expect(writes()).toEqual([{ url: "/api/attendance/corrections/c1/withdraw", body: undefined }]);
      expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    });
});

describe("correction dialog", () => {
  it("sends the next-day tick and says what a direct correction did", async () => {
    handler = () => ({ status: 201, body: { after: day("HALF_DAY", null, null), overtimeReview: "REMOVED", returnedLeave: { type: "CASUAL", daysReturned: 1 } } });
    const onClose = vi.fn();
    render(tree(<CorrectionDialog target={{ mode: "direct", date: "2026-12-01", userId: "u2", userName: "Asha" }} onClose={onClose} />));
    expect(screen.getByText(/Times are India time/)).toBeTruthy();
    expect(screen.getByText(/that leave day is cancelled/)).toBeTruthy();
    type("Check-in time", "18:00");
    type("Check-out time", "01:30");
    fireEvent.click(screen.getByRole("checkbox"));
    type("Reason", "Night shoot");
    click("Correct day");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes()[0].body).toEqual({ userId: "u2", date: "2026-12-01", reason: "Night shoot", checkIn: "18:00", checkOut: "01:30", checkOutNextDay: true });
    expect(toasted.success).toHaveBeenCalledWith("Day corrected. The day counts as a half day. The approved overtime of that day is removed. It is no longer a leave day.");
  });

  it("ignores the X while saving, and a late answer leaves the next employee's dialog alone", async () => {
    let answer: (a: Answer) => void = () => {};
    handler = () => new Promise<Answer>((resolve) => { answer = resolve; });
    const onClose = vi.fn();
    const client = new QueryClient();
    const dialog = (id: string, name: string) => tree(<CorrectionDialog target={{ mode: "direct", date: "2026-12-01", userId: id, userName: name }} onClose={onClose} />, client);
    const { rerender } = render(dialog("u2", "Asha"));
    type("Check-in time", "09:05");
    type("Reason", "Client shoot");
    click("Correct day");
    await waitFor(() => expect(writes()).toHaveLength(1));
    click("Close");
    await pause();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    rerender(dialog("u3", "Ravi"));
    expect((screen.getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("");
    type("Reason", "Forgot to check in");
    answer({ status: 201, body: {} });
    await pause();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("Forgot to check in");
    click("Close");
    expect(await screen.findByRole("alertdialog")).toBeTruthy(); // the new form is still guarded
  });
});

it("shows the history in India time on any device", () => {
  expect(new Date("2026-12-01T03:35:00.000Z").getTimezoneOffset()).not.toBe(-330);
  render(<AttendanceHistoryTable loading={false} isError={false} showEmployee={false} rows={[{
    id: "a1", date: "2026-12-01", status: "PRESENT", checkInAt: "2026-12-01T03:35:00.000Z", checkOutAt: "2026-12-01T12:30:00.000Z",
    overtimeCheckInAt: "2026-12-01T13:00:00.000Z", overtimeCheckOutAt: "2026-12-01T14:00:00.000Z",
  }]} />);
  expect(screen.getByText("09:05")).toBeTruthy();
  expect(screen.getByText("18:00")).toBeTruthy();
  expect(screen.getByText("18:30 – 19:30")).toBeTruthy();
});

describe("correction notices", () => {
  it("open the attendance page of the reader on that request", () => {
    const notice = { type: "ATTENDANCE", referenceType: "ATTENDANCE_CORRECTION", referenceId: "c1", actionUrl: "/attendance" };
    expect(notificationTarget(notice, { systemRole: "EMPLOYEE" })).toBe("/employee/attendance?correction=c1");
    for (const systemRole of ["MANAGER", "SUPER_ADMIN"]) expect(notificationTarget(notice, { systemRole })).toBe("/attendance?correction=c1");
    expect(canOpenPath({ systemRole: "EMPLOYEE" }, "/employee/attendance?correction=c1")).toBe(true);
    expect(notificationTarget({ referenceType: "OVERTIME", referenceId: "o1" }, { systemRole: "MANAGER" })).toBe("/attendance");
  });
});

describe("attendance page", () => {
  const page = (access: object, more: Handler = () => ({ body: [] })): Handler => (method, url, body) => {
    if (url.includes("/attendance/today")) return { body: { checkedIn: false, leaveToday: null, canViewAll: false, canCorrect: false, ...access } };
    if (url.includes("/overtime/access")) return { body: { canApprove: false } };
    return more(method, url, body);
  };
  const history = [
    { id: "a1", userId: "me", userName: "Me", date: "2026-12-01", status: "PRESENT" },
    { id: "a2", userId: "u2", userName: "Asha", date: "2026-12-02", status: "ABSENT" },
  ];

  it("offers a request for one's own day and a direct correction for others", async () => {
    handler = page({ canViewAll: true, canCorrect: true }, (_m, url) => ({ body: url.includes("/api/users") || url.includes("/corrections") || url.includes("/overtime") ? [] : history }));
    render(tree(<AttendancePage />));
    fireEvent.click(await screen.findByRole("button", { name: "Correct 2026-12-02 for Asha" }));
    expect(await screen.findByText("Correct a day for Asha")).toBeTruthy();
    click("Cancel");
    fireEvent.click(await screen.findByRole("button", { name: "Correct 2026-12-01 for Me" }));
    expect(await screen.findByRole("heading", { name: "Ask for a correction" })).toBeTruthy();
  });

  it("does not offer Correct a Day without the right", async () => {
    handler = page({});
    render(tree(<AttendancePage />));
    expect(await screen.findByTestId("check-in-btn")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Correct a Day" })).toBeNull();
  });

  it("fills the picker from the names-only list, without oneself, when the team list is not allowed", async () => {
    handler = page({ canCorrect: true }, (_m, url) => ({ body: url.includes("/users/assignees") ? [{ id: "me", name: "Me" }, { id: "u2", name: "Asha" }] : [] }));
    render(tree(<AttendancePage />));
    fireEvent.click(await screen.findByRole("button", { name: "Correct a Day" }));
    fireEvent.click(await screen.findByRole("combobox", { name: "Employee" }));
    expect(await screen.findByRole("option", { name: "Asha" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Me" })).toBeNull();
    expect(reads("/users").every((c) => c.url.includes("/assignees"))).toBe(true);
  });

  it("says so when the list of employees cannot be loaded", async () => {
    handler = page({ canCorrect: true }, (_m, url) => (url.includes("/users/assignees") ? { status: 500, body: {} } : { body: [] }));
    render(tree(<AttendancePage />));
    fireEvent.click(await screen.findByRole("button", { name: "Correct a Day" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load the list of employees/);
  });

  it("opens the Corrections tab on the linked request, also when it is decided", async () => {
    window.history.replaceState(null, "", "/attendance?correction=c1");
    handler = page({ canCorrect: true }, (_m, url) => ({ body: url.includes("/corrections") && !url.includes("status=") ? [{ ...row, status: "WITHDRAWN", preview: null }] : [] }));
    render(tree(<AttendancePage />));
    const shown = (await screen.findByText("Withdrawn")).closest("tr")!;
    expect(shown.getAttribute("aria-current")).toBe("true");
  });
});
