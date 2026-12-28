import { describe, expect, it } from "vitest";
import { cancelBlockedReason, overdueDays } from "../../artifacts/agency-os/src/components/invoices/invoice-helpers";
import { statusOptions } from "../../artifacts/agency-os/src/components/purchase-orders/po-common";
import { buildInvoiceHtml } from "../../artifacts/agency-os/src/lib/pdf-print";
import { stateCodeFromName } from "../../artifacts/agency-os/src/lib/money";
import { stateCodeOf } from "../../artifacts/api-server/src/lib/money";

describe("overdue invoices", () => {
  const inv = { status: "SENT", dueDate: "2026-12-01", total: 100, balanceDue: 40 };
  it("comes from the due date and the balance", () => {
    expect(overdueDays(inv, "2026-12-11")).toBe(10);
    expect(overdueDays(inv, "2026-12-01")).toBe(0);
    for (const change of [{ balanceDue: 0 }, { status: "DRAFT" }, { status: "CANCELLED" }, { invoiceType: "PROFORMA" }, { dueDate: null }]) {
      expect(overdueDays({ ...inv, ...change }, "2026-12-11")).toBe(0);
    }
  });
  it("a Partially Paid label without money does not block cancelling", () => {
    expect(cancelBlockedReason({ status: "SENT", paymentStatus: "PARTIALLY_PAID", paidAmount: 0 })).toBeNull();
  });
});

describe("printed invoice", () => {
  const base = { number: "0001", invoiceDate: "2026-12-01", dueDate: "2026-12-16", notes: "Thank you <b>", termsAndConditions: "Net 15", lineItems: [] };
  it("shows the due date, notes and terms, and marks a cancelled or draft invoice", () => {
    const html = buildInvoiceHtml({ ...base, status: "CANCELLED" });
    expect(html).toContain("Due date:");
    expect(html).toContain("Net 15");
    expect(html).toContain("Thank you &lt;b&gt;");
    expect(html).toContain('<div class="inv-status">CANCELLED</div>');
    expect(buildInvoiceHtml({ ...base, status: "SENT" })).not.toContain('<div class="inv-status">');
  });
});

describe("states and purchase order statuses", () => {
  it("server and web read the same state spellings", () => {
    for (const s of ["Maharashtra", "MH", "27", "27 - Maharashtra", "Jammu & Kashmir", "TamilNadu", "new delhi"]) {
      expect(stateCodeOf(s), s).toBe(stateCodeFromName(s));
    }
  });
  it("offers only cancel on a received order", () => {
    expect(statusOptions("RECEIVED")).toEqual(["RECEIVED", "CANCELLED"]);
  });
});
