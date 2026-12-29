// @vitest-environment jsdom
// The Pay details dialog, the zero-salary warning's name list and the Holidays card, against a stubbed API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { PayDetailsDialog } from "../../artifacts/agency-os/src/components/payroll/pay-details-dialog";
import { payPatch, toPayForm, validatePayForm, zeroSalaryNames, type PayDetails } from "../../artifacts/agency-os/src/components/payroll/pay-details-logic";
import { HolidaysCard } from "../../artifacts/agency-os/src/components/settings/holidays-card";
import PayrollPage from "../../artifacts/agency-os/src/pages/payroll";
import { todayIST } from "../../artifacts/agency-os/src/lib/ist";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", systemRole: "HR" } }) }));

type Handler = (method: string, url: string, body: any) => { status?: number; body?: unknown };
let handler: Handler;
const calls: Array<{ method: string; url: string; body: any }> = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const res = handler(method, String(url), body);
    const status = res.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(res.body ?? {}), { status });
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
const writes = () => calls.filter((c) => c.method !== "GET");

const saved: PayDetails = {
  userId: "u1", name: "Asha", monthlySalary: 0, bankAccountNo: "••••7890", bankIfsc: "HDFC0001234", panNumber: null, canEditSalary: true, canEditBank: true,
};

describe("pay details", () => {
  it("sends only what changed; an untouched account is kept, a removed one is null", () => {
    const form = toPayForm(saved);
    expect(payPatch(saved, form)).toEqual({});
    expect(payPatch(saved, { ...form, monthlySalary: "42000", panNumber: "abcde1234f" })).toEqual({ monthlySalary: 42000, panNumber: "ABCDE1234F" });
    expect(payPatch(saved, { ...form, removeAccount: true, bankIfsc: "" })).toEqual({ bankAccountNo: null, bankIfsc: null });
    expect(payPatch({ ...saved, canEditSalary: false }, { ...form, monthlySalary: "5", panNumber: "ABCDE1234F" })).toEqual({ panNumber: "ABCDE1234F" });
    expect(payPatch({ ...saved, canEditBank: false }, { ...form, bankIfsc: "" })).toEqual({});
    expect(validatePayForm({ ...form, monthlySalary: "1e5" }).monthlySalary).toBeTruthy();
  });

  it("names the employees without a salary", () => {
    expect(zeroSalaryNames([{ name: "A", monthlySalary: 0 }, { name: "B", monthlySalary: 10 }, { email: "c@x", monthlySalary: null }])).toEqual(["A", "c@x"]);
  });

  it("shows field errors, then saves and closes", async () => {
    handler = () => ({ body: saved });
    const onClose = vi.fn();
    wrap(<PayDetailsDialog employee={{ userId: "u1", name: "Asha" }} onClose={onClose} />);
    await screen.findByLabelText("IFSC");
    type("Monthly salary (INR)", "42000");
    type("PAN", "nope");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/PAN/);
    expect(writes()).toEqual([]);

    type("PAN", "abcde1234f");
    type("Bank account number", "0012 3456 7899");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes()).toEqual([{
      method: "PATCH", url: "/api/payroll/u1/pay-details",
      body: { monthlySalary: 42000, bankAccountNo: "001234567899", panNumber: "ABCDE1234F" },
    }]);
  });

  it.each([46000, 0])("refuses a salary it cannot read instead of saving 0 (saved salary %i)", async (monthlySalary) => {
    handler = () => ({ body: { ...saved, monthlySalary } });
    const onClose = vi.fn();
    wrap(<PayDetailsDialog employee={{ userId: "u1", name: "Asha" }} onClose={onClose} />);
    // A number input reports "" for text it cannot read; jsdom and Chromium differ on which text that is.
    expect(((await screen.findByLabelText("Monthly salary (INR)")) as HTMLInputElement).type).toBe("text");
    for (const typed of ["48000/-", "48,000", "48000e"]) {
      type("Monthly salary (INR)", typed);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect((await screen.findByRole("alert")).textContent).toMatch(/for example 42000/);
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(writes()).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("puts a server refusal on its field and asks before discarding typed values", async () => {
    handler = (method) => method === "GET"
      ? { body: saved }
      : { status: 400, body: { error: { code: "BAD_REQUEST", message: "Monthly salary is too large", field: "monthlySalary" } } };
    const onClose = vi.fn();
    wrap(<PayDetailsDialog employee={{ userId: "u1", name: "Asha" }} onClose={onClose} />);
    await screen.findByLabelText("IFSC");
    type("Monthly salary (INR)", "999");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Monthly salary is too large");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("ignores the X while saving, and a late answer leaves the next employee's dialog alone", async () => {
    const pending: Array<(res: Response) => void> = [];
    handler = (_m, url) => ({ body: { ...saved, userId: url.includes("u2") ? "u2" : "u1" } });
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) =>
      init.method === "PATCH" ? new Promise<Response>((resolve) => pending.push(resolve)) : answer(url, init));
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (id: string, name: string) => (
      <QueryClientProvider client={client}>
        <ConfirmProvider><PayDetailsDialog employee={{ userId: id, name }} onClose={onClose} /></ConfirmProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree("u1", "Asha"));
    await screen.findByLabelText("IFSC");
    type("PAN", "ABCDE1234F");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    rerender(tree("u2", "Dev"));
    await waitFor(() => expect((screen.getByLabelText("PAN") as HTMLInputElement).value).toBe(""));
    type("PAN", "PQRST1234L");
    pending[0](new Response(JSON.stringify(saved), { status: 200 }));
    await new Promise((r) => setTimeout(r, 50));
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText("PAN") as HTMLInputElement).value).toBe("PQRST1234L");
    // The new form is still guarded: closing it asks first.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });

  it("shows the salary read-only to a payroll manager who is not Super Admin; the rest works", async () => {
    handler = () => ({ body: { ...saved, canEditSalary: false } });
    wrap(<PayDetailsDialog employee={{ userId: "u1", name: "Asha" }} onClose={() => {}} />);
    expect(((await screen.findByLabelText("Monthly salary (INR)")) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Only a Super Admin can change the salary.")).toBeTruthy();
    type("PAN", "ABCDE1234F");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toMatchObject([{ body: { panNumber: "ABCDE1234F" } }]));
  });

  it("locks everything on an administrator account", async () => {
    handler = () => ({ body: { ...saved, canEditSalary: false, canEditBank: false } });
    wrap(<PayDetailsDialog employee={{ userId: "u1", name: "Asha" }} onClose={() => {}} />);
    for (const label of ["Monthly salary (INR)", "Bank account number", "IFSC", "PAN"]) {
      expect(((await screen.findByLabelText(label)) as HTMLInputElement).disabled).toBe(true);
    }
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("This person has a manager-level role or admin access. Only a Super Admin can change their pay details.")).toBeTruthy();
  });
});

describe("payroll page", () => {
  const row = (userId: string, name: string, monthlySalary: number) => ({ userId, name, monthlySalary, bankAccountNo: "Not provided" });
  const openLastYear = async (employees: unknown[]) => {
    handler = (_method, url) => {
      if (url.endsWith("/holidays/access")) return { body: { canManage: true } };
      if (url.includes("/payroll/summary")) return { body: { canManage: true, finalized: false, employees } };
      if (url.includes("/pay-details")) return { body: saved };
      if (url.includes("/payroll/")) return { body: { status: "NONE", finalized: false } };
      return { body: [] };
    };
    wrap(<PayrollPage />);
    fireEvent.change(screen.getByLabelText("Payroll month"), { target: { value: "2024-01" } });
    fireEvent.click(await screen.findByRole("button", { name: /Finalize month/ }));
    return screen.findByRole("alertdialog");
  };

  it("names the employees with a salary of 0 and finalizes only after an explicit confirm", async () => {
    const dialog = await openLastYear([row("u1", "Asha", 0), row("u2", "Dev", 50000)]);
    expect(dialog.textContent).toMatch(/1 employee has a salary of 0.*: Asha\./);
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Finalize with salary 0" }));
    await waitFor(() => expect(writes()).toMatchObject([{ method: "POST", url: "/api/payroll/runs/2024-01/finalize" }]));
  });

  it("does not warn when everyone has a salary, and opens Pay details from the register", async () => {
    const dialog = await openLastYear([row("u1", "Asha", 40000)]);
    expect(dialog.textContent).not.toMatch(/salary of 0/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Pay details of Asha" }));
    expect(await screen.findByLabelText("Bank account number")).toBeTruthy();
    expect(screen.getByTestId("holidays-card")).toBeTruthy(); // HR has no Settings module, so it is here too
  });
});

describe("payroll page: pending corrections and holiday access", () => {
  const openDialog = async (pendingCorrections: number | undefined, canManageHolidays = true) => {
    handler = (_method, url) => {
      if (url.endsWith("/holidays/access")) return { body: { canManage: canManageHolidays } };
      if (url.includes("/payroll/summary")) {
        return { body: { canManage: true, finalized: false, pendingCorrections, employees: [{ userId: "u1", name: "Asha", monthlySalary: 40000 }] } };
      }
      if (url.includes("/payroll/")) return { body: { status: "NONE", finalized: false } };
      return { body: [] };
    };
    wrap(<PayrollPage />);
    fireEvent.change(screen.getByLabelText("Payroll month"), { target: { value: "2024-01" } });
    fireEvent.click(await screen.findByRole("button", { name: /Finalize month/ }));
    return screen.findByRole("alertdialog");
  };

  it("warns about undecided attendance corrections, and still lets the month be finalized", async () => {
    const dialog = await openDialog(2);
    expect(dialog.textContent).toMatch(/2 attendance corrections for this month are still pending/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Finalize month" }));
    await waitFor(() => expect(writes()).toMatchObject([{ method: "POST", url: "/api/payroll/runs/2024-01/finalize" }]));
  });

  it("does not mention corrections when none are pending", async () => {
    expect((await openDialog(0)).textContent).not.toMatch(/attendance correction/);
  });

  it("tells a payroll manager without holiday access how to get it", async () => {
    await openDialog(0, false);
    expect(screen.getByTestId("holidays-no-access").textContent).toMatch(/Ask a Super Admin to give you the Attendance module/);
    expect(screen.queryByTestId("holidays-card")).toBeNull();
  });
});

describe("holidays card", () => {
  const year = todayIST().slice(0, 4);
  const list = [
    { id: "h1", name: "Republic Day", date: `${year}-01-26`, type: "NATIONAL", isPaid: true },
    { id: "h2", name: "Old Day", date: "2020-01-26", type: "COMPANY", isPaid: false },
  ];

  it("is hidden from people who may not manage holidays", async () => {
    handler = () => ({ body: { canManage: false } });
    wrap(<HolidaysCard />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByTestId("holidays-card")).toBeNull();
    expect(screen.queryByTestId("holidays-no-access")).toBeNull();
  });

  it("says how many approved leave requests include a day that was added or deleted", async () => {
    let onDay = 3;
    handler = (method, url, body) => {
      if (url.endsWith("/access")) return { body: { canManage: true } };
      if (method === "GET") return { body: list };
      if (method === "POST") return { status: 201, body: { id: "h3", ...body, approvedLeaveRequests: onDay } };
      return { body: { approvedLeaveRequests: onDay } };
    };
    wrap(<HolidaysCard />);
    await screen.findByText("Republic Day");
    const add = () => {
      type("Name", "Diwali");
      type("Date", `${year}-11-08`);
      fireEvent.click(screen.getByRole("button", { name: "Add holiday" }));
    };
    add();
    const notice = (await screen.findByRole("status")).textContent;
    expect(notice).toMatch(/Diwali was added\. 3 approved leave requests include .*balance is not adjusted automatically/);
    // The count includes unpaid leave and weekends, where nothing was charged: the advice must not say the balance is wrong.
    expect(notice).toContain("If the day was charged to a leave balance, that balance is not adjusted automatically. In that case, leave that has not started yet can be cancelled");
    expect(notice).not.toContain("To correct it");

    onDay = 1;
    fireEvent.click(screen.getByRole("button", { name: "Delete Republic Day" }));
    expect((await screen.findByRole("alertdialog")).textContent).toMatch(/leave balance is not adjusted/);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Republic Day was deleted\. 1 approved leave request includes /));
    expect(screen.getByRole("status").textContent).toContain("If the day should now be charged to a leave balance, that balance is not adjusted automatically. In that case,");

    onDay = 0;
    add();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("lists the year, adds without submitting the settings form, and deletes after a confirm", async () => {
    handler = (method, url, body) => {
      if (url.endsWith("/access")) return { body: { canManage: true } };
      if (method === "GET") return { body: list };
      if (method === "POST") return { status: 201, body: { id: "h3", ...body } };
      return { body: { approvedLeaveRequests: 0 } };
    };
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    wrap(<form onSubmit={onSubmit}><HolidaysCard /></form>);
    expect(await screen.findByText("Republic Day")).toBeTruthy();
    expect(screen.queryByText("Old Day")).toBeNull();
    expect(screen.getByText(/not counted as an absent day/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add holiday" }));
    expect(await screen.findByText("Choose a date")).toBeTruthy();
    type("Name", "Diwali");
    type("Date", `${year}-11-08`);
    fireEvent.click(screen.getByRole("button", { name: "Add holiday" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: "POST", url: "/api/holidays", body: { name: "Diwali", date: `${year}-11-08`, type: "FESTIVAL", isPaid: true } });

    fireEvent.click(await screen.findByRole("button", { name: "Delete Republic Day" }));
    expect(writes()).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({ method: "DELETE", url: "/api/holidays/h1" });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
