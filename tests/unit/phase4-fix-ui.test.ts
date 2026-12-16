// @vitest-environment jsdom
// Phase 4 QA fix batch: the small UI rules (M1, M3) that live in plain functions.
import { describe, expect, it } from "vitest";
import { cancelBlockedReason } from "../../artifacts/agency-os/src/components/invoices/invoice-helpers";
import { hasCompanyState, pluralize } from "../../artifacts/agency-os/src/lib/money";
import { EMPTY_COMPANY } from "../../artifacts/agency-os/src/hooks/use-company-settings";
import { gstTypeWarnings, resolveGstType } from "../../artifacts/api-server/src/lib/money";

describe("M3: the Cancel action", () => {
  it("is offered for an unpaid issued invoice", () => {
    expect(cancelBlockedReason({ status: "SENT", paidAmount: 0 })).toBeNull();
    expect(cancelBlockedReason({ status: "OVERDUE", paymentStatus: "DELAYED_PAYMENT", paidAmount: "0.00" })).toBeNull();
  });

  it("is replaced by 'Reverse the payments first' for paid and part-paid invoices", () => {
    expect(cancelBlockedReason({ status: "PAID", paidAmount: 1180 })).toBe("Reverse the payments first");
    expect(cancelBlockedReason({ status: "SENT", paidAmount: 500 })).toBe("Reverse the payments first");
    expect(cancelBlockedReason({ status: "SENT", paymentStatus: "PARTIALLY_PAID" })).toBe("Reverse the payments first");
  });

  it("does not apply to drafts and cancelled invoices", () => {
    expect(cancelBlockedReason({ status: "DRAFT" })).toBeNull();
    expect(cancelBlockedReason({ status: "CANCELLED", paidAmount: 100 })).toBeNull();
  });

  it("counts read correctly in the GST panel", () => {
    expect(pluralize(1, "purchase order")).toBe("1 purchase order");
    expect(pluralize(3, "purchase order")).toBe("3 purchase orders");
  });
});

describe("M1: an unset company state is never silent", () => {
  it("the web app knows when the company state is missing", () => {
    expect(hasCompanyState(EMPTY_COMPANY)).toBe(false);
    expect(hasCompanyState({ ...EMPTY_COMPANY, stateCode: "27" })).toBe(true);
    expect(hasCompanyState({ ...EMPTY_COMPANY, state: "Karnataka" })).toBe(true);
    expect(hasCompanyState({ ...EMPTY_COMPANY, gstin: "27AAAAA0000A1Z5" })).toBe(true);
    expect(hasCompanyState(null)).toBe(false);
  });

  it("the server flags it, and also flags an unknown place of supply", () => {
    const unset = { placeOfSupply: "Karnataka" };
    expect(resolveGstType(unset)).toBe("CGST_SGST");
    expect(gstTypeWarnings(unset).map((w) => w.code)).toEqual(["COMPANY_STATE_NOT_SET"]);
    expect(gstTypeWarnings({ companyStateCode: "27" }).map((w) => w.code)).toEqual(["PLACE_OF_SUPPLY_UNKNOWN"]);
    expect(gstTypeWarnings({ companyStateCode: "27", placeOfSupply: "Karnataka" })).toEqual([]);
    expect(gstTypeWarnings({ requested: "NONE" })).toEqual([]);
  });
});
