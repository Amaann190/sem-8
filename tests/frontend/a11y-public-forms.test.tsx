// @vitest-environment jsdom
// The visible labels of the public calendar, proposal and ideation forms belong to their fields (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", systemRole: "SUPER_ADMIN" } }) }));

import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { APPROVAL_TONES } from "../../artifacts/agency-os/src/components/calendar/public-calendar-utils";
import PublicCalendarPage from "../../artifacts/agency-os/src/pages/public-calendar";
import ProposalSharePage from "../../artifacts/agency-os/src/pages/proposal-share";
import ProposalsPage from "../../artifacts/agency-os/src/pages/proposals";
import IdeationPage from "../../artifacts/agency-os/src/pages/ideation";

const post = { id: "p1", title: "Launch reel", platform: "INSTAGRAM", contentType: "REEL", approvalStatus: "PENDING", scheduledAt: null, canReview: true, version: 1 };

let writes: string[];
beforeEach(() => {
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if ((init?.method ?? "GET") !== "GET") writes.push(url);
    const body = url.includes("/public/calendar/") ? { label: "Plan", clientId: "c1", clientName: "Asha Foods", posts: [post] }
      : url.includes("/public/proposals/") ? { title: "Yearly plan", clientName: "Asha Foods", value: 1000, status: "SENT" }
      : url.includes("/ideation/access") ? { create: true, edit: true, approve: true }
      : url.includes("/ideation/overview") ? {}
      : /\/api\/clients/.test(url) ? [{ id: "c1", companyName: "Asha Foods" }]
      : [];
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
}
const openDialog = async (button: string | RegExp, title: string) => {
  fireEvent.click(await screen.findByRole("button", { name: button }));
  return screen.findByRole("dialog", { name: title });
};
const settle = () => new Promise((r) => setTimeout(r, 50));

/** Clicks the visible label. A select takes the focus and stays closed; any other field gets the click itself. */
async function clickLabel(dialog: HTMLElement, text: string) {
  const label = within(dialog).getByText(text, { selector: "label" }) as HTMLLabelElement;
  const field = label.control!;
  expect(field, text).toBeTruthy();
  // Nothing on the control hides the visible text, and no second control answers to it.
  expect(within(dialog).getByLabelText(text)).toBe(field);
  expect(field.getAttribute("aria-label")).toBeNull();
  if (field.getAttribute("role") === "combobox") {
    fireEvent.click(label);
    await settle();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-expanded")).toBe("false");
  } else {
    // jsdom clicks the field but does not move the focus as a browser does, so the click is what is checked.
    const clicked = vi.fn();
    field.addEventListener("click", clicked);
    expect(fireEvent.click(label)).toBe(true);
    expect(clicked, text).toHaveBeenCalledTimes(1);
  }
  return field;
}

describe("the shared calendar", () => {
  const page = () => show(<PublicCalendarPage params={{ shareToken: "tok" }} />);

  it("a label in the idea dialog focuses its field", async () => {
    page();
    const dialog = await openDialog("Suggest Idea", "Suggest New Content Idea");
    for (const text of ["Idea Title", "Target Platform", "Content Type", "Description / Concept Details"]) await clickLabel(dialog, text);
    expect(within(dialog).getByLabelText("Idea Title").getAttribute("aria-required")).toBe("true");
    expect(within(dialog).getByLabelText("Description / Concept Details").getAttribute("aria-required")).toBeNull();
  });

  it("a label in the change request and rejection dialogs focuses its field", async () => {
    page();
    fireEvent.click(await screen.findByRole("button", { name: /Launch reel/ }));
    let dialog = await openDialog("Request Changes", "Request Changes / Revisions");
    for (const text of ["Subject", "Category", "Priority", "Detailed Description", "Reference Image / Document Link (Optional)"]) {
      await clickLabel(dialog, text);
    }
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Request Changes / Revisions" })).toBeNull());

    dialog = await openDialog("Reject", "Reject Content Item");
    const reason = await clickLabel(dialog, "Reason for Rejection");
    expect(reason.getAttribute("aria-required")).toBe("true");
  });

  it("every tile that turns light on hover turns dark in dark mode", () => {
    for (const [status, { tile }] of Object.entries(APPROVAL_TONES)) {
      expect(tile, status).toMatch(/ hover:bg-/);
      expect(tile, status).toMatch(/dark:hover:bg-\w+-950/);
    }
  });
});

describe("proposals", () => {
  it("an empty title is marked invalid and described by its message", async () => {
    show(<ProposalsPage />);
    const dialog = await openDialog("New Proposal", "New Proposal");
    for (const text of ["Title", "Client", "Template", "Status"]) await clickLabel(dialog, text);
    const title = within(dialog).getByLabelText("Title");
    expect(title.getAttribute("aria-invalid")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Create Proposal" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe("Title is required");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(title.getAttribute("aria-describedby")).toBe(alert.id);
    expect(writes).toEqual([]);

    fireEvent.input(title, { target: { value: "Yearly plan" } });
    await waitFor(() => expect(title.getAttribute("aria-invalid")).toBeNull());
    expect(title.getAttribute("aria-describedby")).toBeNull();
    expect(within(dialog).getByRole("group", { name: "Content (Live Document View)" })).toBeTruthy();
    // The editor itself carries the name too, not only the group with its toolbar.
    expect(within(dialog).getByRole("textbox", { name: "Content (Live Document View)" }).getAttribute("aria-multiline")).toBe("true");
  });

  it("the signature field of a shared proposal keeps its name and is described by the terms", async () => {
    show(<ProposalSharePage params={{ token: "tok" }} />);
    const name = await screen.findByRole("textbox", { name: "Your legal full name" });
    expect((screen.getByText("Sign Proposal Digitally", { selector: "label" }) as HTMLLabelElement).control).toBe(name);
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toMatch(/^By clicking Accept, you agree/);
  });
});

describe("ideation", () => {
  it("every label in the idea dialog focuses its own field", async () => {
    show(<IdeationPage />);
    await waitFor(() => expect((screen.getByRole("button", { name: "New Idea" }) as HTMLButtonElement).disabled).toBe(false));
    const dialog = await openDialog("New Idea", "Create New Content Idea");
    const fields = [];
    for (const text of [
      "Client", "Content Type", "Proposed Date", "Topic / Idea Title", "Campaign / Pillar", "Complexity", "Main Concept", "Creative Direction",
      "Hook / Opening Line", "CTA", "Content Outline", "Caption Direction & Assets", "Assigned Ideator", "Reviewer",
    ]) fields.push(await clickLabel(dialog, text));
    expect(new Set(fields.map((field) => field.id)).size).toBe(fields.length);
    // Two month fields are on the page, so this one keeps its longer name.
    const month = within(dialog).getByRole("group").querySelector('input[type="month"]')!;
    expect((within(dialog).getByText("Month", { selector: "label" }) as HTMLLabelElement).control).toBe(month);
    expect(month.getAttribute("aria-label")).toBe("Idea Month");
  });

  it("the filters and the monthly targets are linked to their labels", async () => {
    show(<IdeationPage />);
    for (const name of ["Client", "Content Type", "Approval Status", "Assigned Ideator"]) {
      expect(await screen.findByRole("combobox", { name })).toBeTruthy();
    }
    const dialog = await openDialog("Monthly Targets", `Monthly Content Plan Targets (${(screen.getByLabelText("Month") as HTMLInputElement).value})`);
    const target = within(dialog).getByRole("spinbutton", { name: "STATIC POST target" });
    expect((within(dialog).getByText("STATIC POST", { selector: "label" }) as HTMLLabelElement).control).toBe(target);
  });
});
