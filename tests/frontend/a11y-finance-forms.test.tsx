// @vitest-environment jsdom
// Finance and purchasing forms: every label points at its own control, and a message at its field (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { GstLedgerPanel } from "../../artifacts/agency-os/src/components/invoices/gst-ledger-panel";
import { InvoiceBuilder } from "../../artifacts/agency-os/src/components/invoices/invoice-builder";
import { RecordPaymentDialog } from "../../artifacts/agency-os/src/components/invoices/record-payment-dialog";
import { PoFormView } from "../../artifacts/agency-os/src/components/purchase-orders/po-form-view";
import { PoReceiptDialog } from "../../artifacts/agency-os/src/components/purchase-orders/po-receipt-dialog";
import { QuotationEditor } from "../../artifacts/agency-os/src/components/quotations/quotation-editor";
import { EMPTY_COMPANY } from "../../artifacts/agency-os/src/hooks/use-company-settings";
import ExpensesPage from "../../artifacts/agency-os/src/pages/expenses";
import VendorsPage from "../../artifacts/agency-os/src/pages/vendors";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Asha Rao", systemRole: "SUPER_ADMIN", allowedModules: [] } }) }));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = url.includes("/payments") ? { payments: [], totalPaid: 0, remaining: 1180, invoiceTotal: 1180 }
      : /summary|status|settings/.test(url) ? {}
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (node: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfirmProvider>{node}</ConfirmProvider>
  </QueryClientProvider>,
);

/** Every visible label of the form points at a control, no two at the same one, and no id is used twice. */
function expectLinkedLabels(names: string[]) {
  const labels = [...document.querySelectorAll<HTMLLabelElement>('label[data-slot="label"]')];
  expect(labels.map((label) => label.textContent)).toEqual(expect.arrayContaining(names));
  const controls = labels.map((label) => label.control);
  labels.forEach((label, i) => expect(controls[i], `label "${label.textContent}"`).not.toBeNull());
  expect(new Set(controls).size).toBe(labels.length);
  const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
}

const po = { id: "po1", number: "PO-1", status: "DRAFT", total: "1180", taxAmount: "180", lineItems: [] } as any;

describe("purchase order form", () => {
  const form = () => show(<PoFormView editing={null} clients={[]} vendors={[]} company={EMPTY_COMPANY} saving={false} onCancel={() => {}} onSubmit={() => {}} />);

  it("links the GSTIN message to the GSTIN field, and only while it is wrong", async () => {
    form();
    const gstin = screen.getByLabelText("Vendor GSTIN");
    expect(gstin.getAttribute("aria-invalid")).not.toBe("true");
    expect(gstin.hasAttribute("aria-describedby")).toBe(false);

    fireEvent.change(gstin, { target: { value: "27ABC" } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Enter a valid 15-character GSTIN, or leave it empty.");
    expect(gstin.getAttribute("aria-invalid")).toBe("true");
    expect(gstin.getAttribute("aria-describedby")).toBe(alert.id);

    fireEvent.change(gstin, { target: { value: "" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(gstin.getAttribute("aria-invalid")).not.toBe("true");
    expect(gstin.hasAttribute("aria-describedby")).toBe(false);
  });

  it("links every label and describes the status", () => {
    form();
    expectLinkedLabels(["PO Number", "Status", "Order Date", "Delivery Date", "Client / Vendor", "Vendor GSTIN", "Billing Address", "Notes", "Terms & Conditions"]);
    const hint = document.getElementById(screen.getByRole("combobox", { name: "Status" }).getAttribute("aria-describedby")!);
    expect(hint?.textContent).toBe("Received is set by logging the vendor receipt.");
  });
});

describe("record payment", () => {
  const open = async () => {
    show(<RecordPaymentDialog invoice={{ id: "i1", number: "INV-1", clientName: "Asha Foods", total: "1180", currency: "INR" } as any} canEdit canReverse onClose={() => {}} onChanged={() => {}} />);
    return screen.findByLabelText("Amount received");
  };

  it("the amount label leads to the amount", async () => {
    const amount = await open();
    const label = within(screen.getByRole("dialog")).getByText("Amount received") as HTMLLabelElement;
    expect(label.control).toBe(amount);
    expect(amount.getAttribute("aria-required")).toBe("true");
    // jsdom clicks the control but does not move the focus the way a browser does, so the click is what is checked.
    const clicked = vi.fn();
    amount.addEventListener("click", clicked);
    expect(fireEvent.click(label)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("links every label, and the method label focuses the closed select", async () => {
    await open();
    expectLinkedLabels(["Amount received", "TDS deducted", "Payment date", "Payment method", "Transaction ID / reference", "Payment delay (days past due date)", "Payment notes"]);
    fireEvent.click(screen.getByText("Payment method"));
    const method = screen.getByRole("combobox", { name: "Payment method" });
    expect(document.activeElement).toBe(method);
    expect(method.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the other finance forms link every label", () => {
  it("vendor bill", () => {
    show(<PoReceiptDialog po={po} onClose={() => {}} onSubmit={async () => {}} />);
    expectLinkedLabels(["Vendor Receipt / Invoice Number", "Receipt Date", "Payment Mode", "Vendor GSTIN", "Receipt Document / Bill URL"]);
  });

  it("invoice, also with the quick client form open", async () => {
    show(<InvoiceBuilder onBack={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add New Client" }));
    expectLinkedLabels(["Invoice No", "Invoice Date", "Due Date", "Currency", "Select Client", "Billing Address", "City", "State / Place of Supply", "Client GSTIN", "Discount (Optional):", "Notes"]);
    // The browser tests find the select by this name.
    expect(screen.getByRole("combobox", { name: "Choose a client from directory" })).toBe((screen.getByText("Select Client") as HTMLLabelElement).control);
    expect(screen.getByRole("group", { name: "Document Type" })).toBeTruthy();
    // A blank number is accepted, so it is not announced as required.
    expect(screen.getByLabelText("Invoice No").getAttribute("aria-required")).toBe("false");
  });

  it("quotation", () => {
    show(<QuotationEditor onBack={() => {}} onSaved={() => {}} />);
    expectLinkedLabels(["Currency", "Valid Until", "Select Client", "Client Phone", "Client Email", "Client GSTIN", "Address", "City", "State", "PIN Code", "Notes", "Terms & Conditions", "Authorised Signatory Name"]);
  });

  it("expense", async () => {
    show(<ExpensesPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Log .*Expense|Add Expense|New Expense/ }))[0]);
    await screen.findByLabelText("Spend Date");
    expectLinkedLabels(["Category", "Spend Date", "Description", "Total Amount (₹ incl. GST)", "GST Rate (%)", "Vendor Name", "Vendor GSTIN", "Internal Notes"]);
  });

  it("vendor", async () => {
    show(<VendorsPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add / }))[0]);
    await screen.findByLabelText("Type");
    expectLinkedLabels(["Partner / Creator Full Name", "Type", "Niche / Category", "Email", "Phone / WhatsApp", "Instagram Handle", "Followers Count", "Commercial Rate Per Reel (₹)", "City", "State"]);
  });
});

describe("invoice headings that are not labels", () => {
  it("are as tall as the label of the field beside them", async () => {
    show(<InvoiceBuilder onBack={() => {}} />);
    const lineHeight = (el: HTMLElement) => [...el.classList].filter((c) => /^(text-(xs|sm|base)|leading-.+)$/.test(c)).sort();
    const beside = lineHeight(await screen.findByText("Currency", { selector: "label" }));
    expect(beside).toEqual(["text-xs"]);
    expect(lineHeight(screen.getByText("GST Type (from place of supply)"))).toEqual(beside);
    expect(lineHeight(screen.getByText("Document Type"))).toEqual(beside);
  });
});

describe("colours that say something", () => {
  it("only the chosen document type is filled", async () => {
    show(<InvoiceBuilder onBack={() => {}} />);
    const tax = await screen.findByRole("button", { name: "Tax Invoice" });
    const proforma = screen.getByRole("button", { name: "Proforma Invoice (PI)" });
    const filled = (button: HTMLElement) => ["bg-primary", "bg-purple-600"].some((c) => button.classList.contains(c));
    expect([filled(tax), filled(proforma)]).toEqual([true, false]);
    expect(proforma.classList.contains("text-white")).toBe(false);
    fireEvent.click(proforma);
    expect([filled(tax), filled(proforma)]).toEqual([false, true]);
    expect(proforma.classList.contains("text-white")).toBe(true);
    fireEvent.click(tax);
    expect([filled(tax), filled(proforma)]).toEqual([true, false]);
  });

  it("the GST table, white in both themes, has a light row hover in both", async () => {
    const head = { cgst: 1, sgst: 1, igst: 0, total: 2, taxable: 10, count: 1 };
    const summary = { period: "2026-12", from: "2026-12-01", to: "2026-12-31", output: head, itc: head, net: { cgst: 0, sgst: 0, igst: 0, total: 0 } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(summary), { status: 200, headers: { "content-type": "application/json" } })));
    show(<GstLedgerPanel />);
    const table = await screen.findByRole("table");
    expect([...table.classList]).toEqual(expect.arrayContaining(["[&_tr]:hover:bg-slate-100", "dark:[&_tr]:hover:bg-slate-100"]));
  });
});
