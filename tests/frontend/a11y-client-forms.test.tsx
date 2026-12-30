// @vitest-environment jsdom
// The client forms and the company details form: each label names its control, and an error is tied to its field.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { CompanyDetailsForm } from "../../artifacts/agency-os/src/components/common/company-details-form";
import { EditClientDialog } from "../../artifacts/agency-os/src/components/clients/edit-client-dialog";
import ClientsPage from "../../artifacts/agency-os/src/pages/clients";
import ClientDetailPage from "../../artifacts/agency-os/src/pages/clients/detail";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", systemRole: "SUPER_ADMIN" } }) }));

const client: any = { id: "c1", companyName: "Acme", status: "ACTIVE", category: "RETAINER", health: "GREEN", deliverableQuotas: [] };
const writes: string[] = [];

beforeEach(() => {
  writes.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET") writes.push(`${method} ${url.pathname}`);
    const bodies: Record<string, unknown> = { "/api/clients": [client], "/api/clients/c1": client, "/api/settings/company": {} };
    return new Response(JSON.stringify(bodies[url.pathname] ?? []), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(ui: ReactElement) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queries}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
}

/** The text of the elements that aria-describedby points at. */
function description(control: HTMLElement): string[] {
  return (control.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? `nothing has the id ${id}`);
}

function expectError(control: HTMLElement, message: string) {
  expect(control.getAttribute("aria-invalid")).toBe("true");
  expect(description(control)).toEqual([message]);
}

function expectNoError(control: HTMLElement) {
  expect(control.getAttribute("aria-invalid")).not.toBe("true");
  expect(description(control)).toEqual([]);
}

/** Every named control is found through a visible <label>, not through an aria-label. */
function expectVisibleLabels(root: HTMLElement, names: string[]) {
  for (const name of names) {
    const control = within(root).getByLabelText(name) as HTMLInputElement;
    expect([name, control.getAttribute("aria-label"), control.labels?.[0]?.textContent]).toEqual([name, null, name]);
  }
}

describe("Edit client dialog", () => {
  it("ties a bad GSTIN to the GSTIN field, and lets go once it is right", () => {
    const onSave = vi.fn();
    show(<EditClientDialog open onOpenChange={() => {}} client={client} saving={false} onSave={onSave} />);
    const gstin = screen.getByLabelText("GSTIN");
    expectNoError(gstin);

    fireEvent.change(gstin, { target: { value: "27ABC" } });
    fireEvent.click(screen.getByText("Save Changes"));
    expectError(gstin, "Enter a valid 15-character GSTIN");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expectNoError(screen.getByLabelText("PAN"));
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(gstin, { target: { value: "" } });
    fireEvent.click(screen.getByText("Save Changes"));
    expectNoError(gstin);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("ties every other message to its own field", () => {
    show(<EditClientDialog open onOpenChange={() => {}} client={client} saving={false} onSave={() => {}} />);
    const bad: Array<[string, string, string]> = [
      ["Email", "nope", "Enter a valid email address"],
      ["Website URL", "nope", "Enter a full address starting with http:// or https://"],
      ["PAN", "nope", "Enter a valid 10-character PAN"],
      ["PIN Code", "12", "PIN code must be 6 digits"],
      ["Monthly Retainer (₹)", "-1", "Enter an amount of 0 or more"],
    ];
    for (const [name, value] of bad) fireEvent.change(screen.getByLabelText(name), { target: { value } });
    fireEvent.click(screen.getByText("Save Changes"));
    for (const [name, , message] of bad) expectError(screen.getByLabelText(name), message);
  });

  it("says that the company name is missing", () => {
    const onSave = vi.fn();
    show(<EditClientDialog open onOpenChange={() => {}} client={client} saving={false} onSave={onSave} />);
    const name = screen.getByLabelText("Company Name");
    fireEvent.change(name, { target: { value: "  " } });
    fireEvent.click(screen.getByText("Save Changes"));
    expectError(name, "Company name is required");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps the ids of its fields and marks the company name as required", () => {
    show(<EditClientDialog open onOpenChange={() => {}} client={client} saving={false} onSave={() => {}} />);
    const name = screen.getByLabelText("Company Name") as HTMLInputElement;
    expect([name.id, name.getAttribute("aria-required"), name.required]).toEqual(["edit-company-name", "true", false]);
    expect(screen.getByLabelText("GSTIN").id).toBe("edit-gstin");
    expect(screen.getByLabelText("State").id).toBe("edit-state");
    expect(screen.getByLabelText("Notes & Directives").id).toBe("edit-notes");
  });
});

describe("Clients page", () => {
  it("ties the messages of the add form to their fields", async () => {
    show(<ClientsPage />);
    fireEvent.click(await screen.findByTestId("add-client-btn"));
    const dialog = await screen.findByRole("dialog");
    expectVisibleLabels(dialog, [
      "Client Name", "Contact Person", "Billing Category", "Email", "Phone", "Service", "Platforms", "Target Audience",
      "Notes & Directives", "Assigned Employee / Account Manager",
    ]);
    const phone = within(dialog).getByLabelText("Phone");
    fireEvent.change(phone, { target: { value: "12" } });
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expectError(within(dialog).getByLabelText("Client Name"), "Required"));
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(description(phone)[0]).toMatch(/phone/i);
    expect(writes).toEqual([]);
  });

  it("labels the pause contract form and describes the revival date", async () => {
    show(<ClientsPage />);
    fireEvent.click(await screen.findByLabelText(/^Pause or Close Contract/));
    const dialog = await screen.findByRole("dialog");
    expectVisibleLabels(dialog, ["Action", "Reason", "Target Revival Date (Optional)", "Internal Handover / Accounting Notes"]);
    expect(description(within(dialog).getByLabelText("Target Revival Date (Optional)")))
      .toEqual(["Set when you expect to follow up or revive this client (e.g. in 2-3 months)."]);
  });
});

describe("Client page", () => {
  it("labels the log activity form", async () => {
    show(<ClientDetailPage id="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Log" }));
    expectVisibleLabels(await screen.findByRole("dialog"), ["Type", "Title", "Description (optional)"]);
  });
});

describe("Company details form", () => {
  it("ties a bad GSTIN to the GSTIN field", async () => {
    show(<CompanyDetailsForm canEdit />);
    const gstin = await screen.findByLabelText("GSTIN");
    fireEvent.change(gstin, { target: { value: "27ABC" } });
    fireEvent.click(screen.getByTestId("company-save"));
    await waitFor(() => expectError(gstin,
      "Enter a valid 15-character GSTIN (state code, 5 letters, 4 digits, letter, digit, letter, digit)"));
    expectNoError(screen.getByLabelText("PAN"));
    expect(writes).toEqual([]);
  });

  it("names each control by its visible label and describes the state with its warning", async () => {
    show(<CompanyDetailsForm canEdit />);
    await screen.findByLabelText("GSTIN");
    expectVisibleLabels(document.body, ["Legal name", "City", "State (decides CGST + SGST vs IGST)", "PIN code", "Logo", "IFSC", "UPI ID"]);
    expect(description(screen.getByTestId("company-state"))).toEqual([screen.getByTestId("company-state-warning").textContent]);
  });
});
