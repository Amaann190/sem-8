// @vitest-environment jsdom
// Labels and messages of the leave, attendance and meeting forms, and the names of Approve and Reject.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { CorrectionDialog } from "../../artifacts/agency-os/src/components/attendance/correction-dialog";
import { ApprovedLeaves } from "../../artifacts/agency-os/src/components/leaves/approved-leaves";
import { MeetingFormDialog } from "../../artifacts/agency-os/src/components/meetings/meeting-form-dialog";
import LeavesPage from "../../artifacts/agency-os/src/pages/leaves";
import { addDaysToDateString, todayIST } from "../../artifacts/agency-os/src/lib/ist";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Me", systemRole: "HR" } }) }));

let answer: (url: string) => unknown;
const writes: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  writes.length = 0;
  answer = () => [];
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : String(input.url ?? input);
    if ((init.method ?? "GET") !== "GET") writes.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(answer(url)), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (node: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfirmProvider>{node}</ConfirmProvider>
  </QueryClientProvider>,
);
/** The texts that aria-describedby points at. An id that is not on the page counts as a failure. */
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => {
  const target = document.getElementById(id);
  if (!target) throw new Error(`No element has the id ${id}`);
  return target.textContent;
});
const control = (label: string) => {
  const visible = screen.getAllByText(label, { selector: "label" });
  expect(visible, label).toHaveLength(1);
  const found = (visible[0] as HTMLLabelElement).control as HTMLElement | null;
  expect(found, `the label "${label}" has a control`).toBeTruthy();
  return found!;
};
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe("leave request form", () => {
  const openForm = async () => {
    answer = (url) => (url.includes("/balance") ? { canApprove: false, casualTotal: 1, casualUsed: 0, sickTotal: 1, sickUsed: 0, earnedTotal: 1, earnedUsed: 0 } : []);
    show(<LeavesPage />);
    fireEvent.click(screen.getByTestId("request-leave-btn"));
    await screen.findByTestId("submit-leave-btn");
  };

  it("links every label to its own control", async () => {
    await openForm();
    expect(control("Leave Type")).toBe(screen.getByTestId("leave-type-select"));
    expect(control("Start Date")).toBe(screen.getByTestId("leave-start-date"));
    expect(control("End Date")).toBe(screen.getByTestId("leave-end-date"));
    expect(control("Reason")).toBe(screen.getByTestId("leave-reason"));
    fireEvent.click(screen.getByText("Leave Type", { selector: "label" }));
    expect(document.activeElement).toBe(screen.getByTestId("leave-type-select"));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("describes an end date before the start date on the End Date field, and drops it once corrected", async () => {
    await openForm();
    const start = control("Start Date");
    const end = control("End Date");
    change(start, "2037-06-10");
    change(end, "2037-06-09");
    fireEvent.click(screen.getByTestId("submit-leave-btn"));
    await waitFor(() => expect(describedBy(end)).toEqual(["End date cannot be before the start date"]));
    expect(end.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("End date cannot be before the start date");
    expect(start.getAttribute("aria-invalid")).not.toBe("true");
    expect(describedBy(start)).toEqual([]);
    expect(writes).toEqual([]);

    change(end, "2037-06-11");
    await waitFor(() => expect(describedBy(end)).toEqual([]));
    expect(end.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("describes both empty dates", async () => {
    await openForm();
    fireEvent.click(screen.getByTestId("submit-leave-btn"));
    await waitFor(() => expect(describedBy(control("Start Date"))).toEqual(["Required"]));
    expect(describedBy(control("End Date"))).toEqual(["Required"]);
  });
});

it("Approve and Reject on a leave request keep their names", async () => {
  const today = todayIST();
  answer = (url) => {
    if (url.includes("/balance")) return { canApprove: true, casualTotal: 1, casualUsed: 0, sickTotal: 1, sickUsed: 0, earnedTotal: 1, earnedUsed: 0 };
    return url.includes("status=PENDING") ? [{ id: "l1", userId: "u2", userName: "Asha", type: "CASUAL", startDate: today, endDate: today, status: "PENDING" }] : [];
  };
  show(<LeavesPage />);
  const tab = await screen.findByTestId("approvals-tab");
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  expect(await screen.findByRole("button", { name: "Approve leave request" })).toBe(screen.getByTestId("approve-leave-l1"));
  expect(screen.getByRole("button", { name: "Reject leave request" })).toBe(screen.getByTestId("reject-leave-l1"));
});

it("cutting leave short describes the days that can be chosen", async () => {
  const today = todayIST();
  answer = () => [{ id: "l1", userId: "u2", userName: "Asha", type: "CASUAL", startDate: today, endDate: addDaysToDateString(today, 2), daysCharged: 3, status: "APPROVED" }];
  show(<ApprovedLeaves currentUserId="me" />);
  fireEvent.click(await screen.findByRole("button", { name: "Cut short" }));
  await screen.findByText("Cut leave short");
  expect(describedBy(control("New last day of leave"))).toEqual([expect.stringMatching(/^From .+ to .+\.$/)]);
});

describe("correction dialog", () => {
  it("links every label to its own control", () => {
    show(<CorrectionDialog target={{ mode: "direct" }} employees={[{ id: "u2", name: "Asha" }]} onClose={() => {}} />);
    const controls = ["Employee", "Day", "Status", "Check-in time", "Check-out time", "Reason"].map(control);
    expect(new Set(controls).size).toBe(6);
    expect(controls.map(describedBy).flat()).toEqual([]);
  });

  it("describes an employee list that did not load, without calling the choice wrong", () => {
    show(<CorrectionDialog target={{ mode: "direct" }} employeesFailed onClose={() => {}} />);
    expect(describedBy(control("Employee"))).toEqual([expect.stringMatching(/^Could not load the list of employees/)]);
    expect(control("Employee").getAttribute("aria-invalid")).not.toBe("true");
  });
});

describe("meeting form", () => {
  const form = (type: "MEETING" | "SHOOT") => show(
    <MeetingFormDialog open onOpenChange={() => {}} modalMode="CREATE" initialMeetingType={type} clients={[]} projects={[]}
      usersList={[{ id: "u1", name: "Asha", email: "asha@example.com" }]} canViewClients canViewProjects canViewTeam onSave={async () => {}} />,
  );

  it("links every label of a meeting to its own control", async () => {
    form("MEETING");
    await screen.findByText("Schedule New Meeting");
    const labels = ["Meeting title", "Schedule Type", "Start Date & Time", "End Date & Time", "Meeting Link (Meet / Zoom)", "Location / Room", "Related Client", "Related Project", "Description / Agenda"];
    expect(new Set(labels.map(control)).size).toBe(labels.length);
    expect(control("Meeting title").getAttribute("aria-required")).toBe("true");
    expect(screen.getByRole("group", { name: "Invite Team Members" })).toBeTruthy();
  });

  it("describes a shoot without a category or crew", async () => {
    form("SHOOT");
    await screen.findByText("Schedule Photo / Video Shoot");
    const labels = ["Shoot Title / Campaign Name", "Shoot Category", "Objective", "Shot List", "Deliverables", "Reference Link", "Special Instructions"];
    expect(new Set(labels.map(control)).size).toBe(labels.length);
    expect(describedBy(control("Shoot Category"))).toEqual(["Choose a category for this shoot."]);
    const crew = screen.getByRole("group", { name: "Assigned Shoot Crew *" });
    expect(describedBy(crew)).toEqual(["Select at least one active team member to assign this shoot."]);
    fireEvent.click(screen.getByText("Asha"));
    expect(describedBy(crew)).toEqual([]);
    expect(screen.getByRole("group", { name: "Equipment & Gear Checklist" })).toBeTruthy();
  });

  it("gives the group headings the same line height as the labels beside them", async () => {
    form("SHOOT");
    await screen.findByText("Schedule Photo / Video Shoot");
    // text-xs on a Label drops the leading-none of its base classes, so a heading must not add it back.
    expect(screen.getByText("Objective", { selector: "label" }).classList.contains("leading-none")).toBe(false);
    for (const heading of ["Equipment & Gear Checklist", "Assigned Shoot Crew *"]) {
      const { classList } = screen.getByText(heading, { selector: "p" });
      expect(classList.contains("text-xs"), heading).toBe(true);
      expect(classList.contains("leading-none"), heading).toBe(false);
    }
  });
});

// The Hawan screen is switched off by a constant, so its two group headings are checked in the source.
it("the Hawan group headings keep the line height of the labels beside them", () => {
  const source = readFileSync("artifacts/agency-os/src/pages/hawan.tsx", "utf8");
  for (const id of ["hawan-media", "hawan-platforms"]) {
    const classes = new RegExp(`<p id="${id}" className="([^"]+)"`).exec(source)?.[1].split(" ");
    expect(classes, id).toContain("text-xs");
    expect(classes, id).not.toContain("leading-none");
  }
});
