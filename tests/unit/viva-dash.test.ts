// @vitest-environment jsdom
// Pure rules behind the dashboard numbers and the client edit form, and Escape on a confirmation.
import { describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "../../artifacts/agency-os/src/components/ui/dialog";
import { ConfirmProvider, useConfirm } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { daysUntilDue, isInvoiceOverdue, pickDeadlines } from "../../artifacts/api-server/src/services/dashboardService";
import { buildClientUpdate } from "../../artifacts/agency-os/src/components/clients/edit-client-dialog";

const TODAY = "2026-12-28";
const invoice = { status: "SENT", invoiceType: "TAX", dueDate: "2026-12-27", total: 1000 };

describe("due days are IST calendar days", () => {
  it("is not overdue on the due day itself, whatever the time", () => {
    expect(daysUntilDue("2026-12-28", TODAY)).toBe(0);
    expect(daysUntilDue(new Date("2026-12-28T00:00:00Z"), TODAY)).toBe(0);
    expect(daysUntilDue("2026-12-27", TODAY)).toBe(-1);
  });
});

describe("overdue invoices", () => {
  it("is decided by the due date and the unpaid balance, not by a status nobody sets", () => {
    expect(isInvoiceOverdue(invoice, 0, TODAY)).toBe(true);
    expect(isInvoiceOverdue(invoice, 1000, TODAY)).toBe(false);
    expect(isInvoiceOverdue({ ...invoice, dueDate: TODAY }, 0, TODAY)).toBe(false);
    for (const status of ["DRAFT", "CANCELLED", "PAID"]) expect(isInvoiceOverdue({ ...invoice, status }, 0, TODAY)).toBe(false);
    expect(isInvoiceOverdue({ ...invoice, invoiceType: "PROFORMA" }, 0, TODAY)).toBe(false);
  });
});

describe("deadline list", () => {
  it("keeps upcoming items visible when many are overdue", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, overdue: true, dueDate: `2026-11-${String((i % 28) + 1).padStart(2, "0")}` }))
      .concat([{ id: "next", overdue: false, dueDate: "2026-12-30" }]);
    const picked = pickDeadlines(items as never, 10);
    expect(picked).toHaveLength(10);
    expect(picked.some((i: any) => i.id === "next")).toBe(true);
  });
});

describe("client edit form", () => {
  it("sends the billing details", () => {
    const update = buildClientUpdate({
      companyName: "Acme", contactPerson: "", phone: "", email: "", category: "RETAINER", status: "ACTIVE", health: "GREEN",
      gstin: "27abcde1234f1z5", panNumber: "", billingAddress: "1 Road", city: "Pune", state: "Maharashtra", postalCode: "411001",
      monthlyRetainer: "25000", reels: "", carousels: "", stories: "", statics: "", notes: "", websiteUrl: "", serviceType: "",
      socialHandles: "", platforms: "", targetAudience: "",
    } as never);
    expect(update).toMatchObject({ gstin: "27ABCDE1234F1Z5", state: "Maharashtra", billingAddress: "1 Road", monthlyRetainer: 25000 });
    expect(update).not.toHaveProperty("deliverableQuotas");
  });
});

describe("Escape on a confirmation", () => {
  it("closes the confirmation only, not the dialog underneath", async () => {
    const onFormChange = vi.fn();
    const Ask = () => {
      const confirm = useConfirm();
      return h("button", { onClick: () => void confirm({ title: "Discard?" }) }, "ask");
    };
    render(h(ConfirmProvider, null, h(Dialog, { open: true, onOpenChange: onFormChange },
      h(DialogContent, null, h(DialogTitle, null, "Form"), h(Ask)))));
    fireEvent.click(screen.getByText("ask"));
    const question = await screen.findByRole("alertdialog");
    fireEvent.keyDown(question, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onFormChange).not.toHaveBeenCalled();
  });
});
