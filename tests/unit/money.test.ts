// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  amountInWords,
  computeTotals,
  formatINR,
  isInterStateSupply,
  isValidGstin,
  isValidIfsc,
  isValidPan,
  pluralize,
  resolveDocTotals,
  resolveInterState,
  round2,
} from "../../artifacts/agency-os/src/lib/money";
import {
  buildInvoiceCsv,
  buildInvoiceSheetModel,
} from "../../artifacts/agency-os/src/lib/invoice-excel-export";
import { buildInvoiceHtml } from "../../artifacts/agency-os/src/lib/pdf-print";
import {
  COMPANY_GSTIN_WARNING,
  EMPTY_COMPANY,
  type CompanySettings,
} from "../../artifacts/agency-os/src/hooks/use-company-settings";

const company: CompanySettings = {
  ...EMPTY_COMPANY,
  legalName: "Test Studio Pvt Ltd",
  state: "Maharashtra",
  stateCode: "27",
  gstin: "27AAAAA0000A1Z5",
  bankName: "Test Bank",
  bankAccountName: "Test Studio Pvt Ltd",
  bankAccountNumber: "123456789012",
  ifsc: "TEST0001234",
};

describe("computeTotals: the shared Phase 4 rule", () => {
  it("taxes each line at its own rate (mixed rates)", () => {
    const t = computeTotals({
      lines: [
        { qty: 1, unitPrice: 1000, taxPercent: 18 },
        { qty: 2, unitPrice: 500, taxPercent: 5 },
      ],
    });
    expect(t.subtotal).toBe(2000);
    expect(t.tax).toBe(230); // 180 + 50
    expect(t.total).toBe(2230);
    expect(t.lines.map((l) => l.tax)).toEqual([180, 50]);
  });

  it("respects a 0% line and never falls back to 18", () => {
    const t = computeTotals({ lines: [{ qty: 3, unitPrice: 100, taxPercent: 0 }] });
    expect(t.tax).toBe(0);
    expect(t.total).toBe(300);
    // A line with no rate at all is 0% too, not 18%.
    const missing = computeTotals({ lines: [{ qty: 1, unitPrice: 100 }] });
    expect(missing.tax).toBe(0);
    expect(missing.lines[0].taxPercent).toBe(0);
  });

  it("takes a line discount (percent or amount) before tax", () => {
    const pct = computeTotals({
      lines: [{ qty: 1, unitPrice: 1000, taxPercent: 18, discount: 10, discountType: "PERCENT" }],
    });
    expect(pct.lineDiscount).toBe(100);
    expect(pct.taxable).toBe(900);
    expect(pct.tax).toBe(162);
    expect(pct.total).toBe(1062);

    const amt = computeTotals({
      lines: [{ qty: 1, unitPrice: 1000, taxPercent: 18, discount: 250, discountType: "AMOUNT" }],
    });
    expect(amt.taxable).toBe(750);
    expect(amt.tax).toBe(135);
    expect(amt.total).toBe(885);
  });

  it("spreads an invoice discount pro-rata to taxable value, before tax", () => {
    const t = computeTotals({
      lines: [
        { qty: 1, unitPrice: 1000, taxPercent: 18 },
        { qty: 1, unitPrice: 3000, taxPercent: 0 },
      ],
      discount: 400,
      discountType: "AMOUNT",
    });
    // 25% of the discount lands on line 1: taxable 900, tax 162. Line 2 takes 300 and has no tax.
    expect(t.lines[0].discountShare).toBe(100);
    expect(t.lines[1].discountShare).toBe(300);
    expect(t.lines[0].taxable).toBe(900);
    expect(t.tax).toBe(162);
    expect(t.discount).toBe(400);
    expect(t.total).toBe(3762);
  });

  it("applies a percent invoice discount to the net taxable value", () => {
    const t = computeTotals({
      lines: [{ qty: 1, unitPrice: 2000, taxPercent: 18 }],
      discount: 10,
      discountType: "PERCENT",
    });
    expect(t.invoiceDiscount).toBe(200);
    expect(t.taxable).toBe(1800);
    expect(t.tax).toBe(324);
    expect(t.total).toBe(2124);
  });

  it("allocates the rounding remainder so the shares sum exactly to the discount", () => {
    const t = computeTotals({
      lines: [
        { qty: 1, unitPrice: 100, taxPercent: 18 },
        { qty: 1, unitPrice: 100, taxPercent: 18 },
        { qty: 1, unitPrice: 100, taxPercent: 18 },
      ],
      discount: 10,
      discountType: "AMOUNT",
    });
    const shares = t.lines.map((l) => l.discountShare);
    expect(round2(shares.reduce((a, b) => a + b, 0))).toBe(10);
    // largest remainder (the same rule as the server): the leftover paisa goes to the first of equal remainders
    expect(shares).toEqual([3.34, 3.33, 3.33]);
  });

  it("clamps a discount that is bigger than the taxable value", () => {
    const fixed = computeTotals({
      lines: [{ qty: 1, unitPrice: 100, taxPercent: 18 }],
      discount: 500,
      discountType: "AMOUNT",
    });
    expect(fixed.taxable).toBe(0);
    expect(fixed.total).toBe(0);
    const pct = computeTotals({
      lines: [{ qty: 1, unitPrice: 100, taxPercent: 18 }],
      discount: 250,
      discountType: "PERCENT",
    });
    expect(pct.taxable).toBe(0);
    expect(pct.tax).toBe(0);
  });

  it("splits CGST and SGST for intra-state and uses IGST for inter-state", () => {
    const lines = [{ qty: 1, unitPrice: 1000, taxPercent: 18 }];
    const intra = computeTotals({ lines, interState: false });
    expect(intra.cgst).toBe(90);
    expect(intra.sgst).toBe(90);
    expect(intra.igst).toBe(0);
    const inter = computeTotals({ lines, interState: true });
    expect(inter.cgst).toBe(0);
    expect(inter.sgst).toBe(0);
    expect(inter.igst).toBe(180);
    expect(inter.total).toBe(intra.total);
  });

  it("keeps cgst + sgst equal to the tax on an odd paise amount", () => {
    const t = computeTotals({ lines: [{ qty: 1, unitPrice: 0.05, taxPercent: 18 }] });
    expect(t.tax).toBe(0.01);
    expect(t.cgst + t.sgst).toBeCloseTo(t.tax, 10);
    expect(t.sgst).toBe(round2(t.tax - t.cgst));
  });

  it("rounds each line to 2 dp and sums the rounded lines", () => {
    const t = computeTotals({
      lines: [
        { qty: 1, unitPrice: 33.33, taxPercent: 18 },
        { qty: 1, unitPrice: 33.33, taxPercent: 18 },
        { qty: 1, unitPrice: 33.33, taxPercent: 18 },
      ],
    });
    expect(t.lines.every((l) => l.tax === 6)).toBe(true); // 5.9994 -> 6.00 each
    expect(t.tax).toBe(18);
    expect(t.total).toBe(117.99);
  });

  it("keeps a zero quantity at zero", () => {
    const t = computeTotals({ lines: [{ qty: 0, unitPrice: 500, taxPercent: 18 }] });
    expect(t.subtotal).toBe(0);
    expect(t.total).toBe(0);
  });

  it("copes with no lines and with null lines", () => {
    expect(computeTotals({ lines: [] }).total).toBe(0);
    expect(computeTotals({ lines: [null, undefined] }).total).toBe(0);
  });
});

describe("place of supply", () => {
  it("compares the company and supply state", () => {
    expect(isInterStateSupply({ companyStateCode: "27", supplyState: "Maharashtra" })).toBe(false);
    expect(isInterStateSupply({ companyStateCode: "27", supplyState: "Karnataka" })).toBe(true);
  });
  it("reads the state from the GSTIN prefix", () => {
    expect(isInterStateSupply({ companyGstin: "27AAAAA0000A1Z5", supplyGstin: "29AAAAA0000A1Z5" })).toBe(true);
    expect(isInterStateSupply({ companyGstin: "27AAAAA0000A1Z5", supplyGstin: "27BBBBB1111B1Z5" })).toBe(false);
  });
  it("returns null when a side is unknown, and resolveInterState then follows gstType", () => {
    expect(isInterStateSupply({ companyStateCode: "27" })).toBeNull();
    expect(resolveInterState({ companyStateCode: "27", gstType: "IGST" })).toBe(true);
    expect(resolveInterState({ companyStateCode: "27", gstType: "CGST_SGST" })).toBe(false);
    expect(resolveInterState({})).toBe(false);
  });
  it("compares states before trusting gstType", () => {
    expect(resolveInterState({ companyStateCode: "27", supplyState: "Maharashtra", gstType: "IGST" })).toBe(false);
  });
});

describe("amountInWords", () => {
  it("uses Indian grouping for INR", () => {
    expect(amountInWords(1234567.5, "INR")).toBe("Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Rupees And Fifty Paise Only");
  });
  it("handles 100 crore and above", () => {
    expect(amountInWords(1000000000, "INR")).toContain("One Hundred Crore");
  });
  it("handles zero and negatives", () => {
    expect(amountInWords(0, "INR")).toContain("Zero");
    expect(amountInWords(-100, "INR")).toContain("Minus");
  });
  it("uses Western grouping and the right currency for USD", () => {
    const words = amountInWords(1500000, "USD");
    expect(words).toContain("Million");
    expect(words).not.toContain("Lakh");
  });
});

describe("formatters and validators", () => {
  it("formatINR shows the sign, groups in lakhs and tolerates bad input", () => {
    expect(formatINR(1234567.5)).toBe("₹12,34,567.50");
    expect(formatINR(-250)).toContain("250.00");
    expect(formatINR(-250)).toContain("-");
    expect(formatINR(null)).toBe("₹0.00");
    expect(formatINR("abc")).toBe("₹0.00");
  });
  it("pluralize", () => {
    expect(pluralize(1, "quotation")).toBe("1 quotation");
    expect(pluralize(2, "quotation")).toBe("2 quotations");
    expect(pluralize(0, "quotation")).toBe("0 quotations");
  });
  it("validates GSTIN, IFSC and PAN, all optional", () => {
    expect(isValidGstin("")).toBe(true);
    expect(isValidGstin("27AAAAA0000A1Z5")).toBe(true);
    expect(isValidGstin("27AAAAA0000A1Z")).toBe(false);
    expect(isValidIfsc("")).toBe(true);
    expect(isValidIfsc("HDFC0001234")).toBe(true);
    expect(isValidIfsc("HDFC1001234")).toBe(false);
    expect(isValidPan("")).toBe(true);
    expect(isValidPan("ABCDE1234F")).toBe(true);
    expect(isValidPan("ABCDE12345")).toBe(false);
  });
});

describe("resolveDocTotals", () => {
  const lineItems = [{ qty: 1, unitPrice: 1000, taxPercent: 18 }];
  it("computes live for a draft that has no id", () => {
    const t = resolveDocTotals({ lineItems }, { interState: false });
    expect(t.total).toBe(1180);
    expect(t.fromServer).toBe(false);
  });
  it("shows the stored server totals for a saved record", () => {
    const t = resolveDocTotals(
      { id: "x", lineItems, subtotal: 1000, taxAmount: 150, total: 1150, cgstAmount: 75, sgstAmount: 75 },
      { interState: false },
    );
    expect(t.fromServer).toBe(true);
    expect(t.total).toBe(1150);
    expect(t.tax).toBe(150);
    expect(t.cgst).toBe(75);
  });
});

describe("invoice print and export show every line", () => {
  const lines = Array.from({ length: 40 }, (_, i) => ({
    description: `Service line ${i + 1}`,
    qty: 1,
    unitPrice: 100,
    taxPercent: 18,
  }));
  const inv: any = {
    number: "INV-2026-27-0001",
    status: "SENT",
    invoiceDate: "2026-08-05",
    dueDate: "2026-08-20",
    currency: "INR",
    clientName: "Client Co",
    clientState: "Maharashtra",
    lineItems: lines,
  };

  it("prints all 40 lines over several sheets", () => {
    const html = buildInvoiceHtml(inv, company);
    for (let i = 1; i <= 40; i++) expect(html).toContain(`Service line ${i}<`);
    expect(html).not.toContain("Company GSTIN not set");
  });

  it("prints the bank block from the company settings only", () => {
    const html = buildInvoiceHtml(inv, company);
    expect(html).toContain("123456789012");
    expect(html).toContain("TEST0001234");
  });

  it("prints a visible warning when the company GSTIN is empty", () => {
    const html = buildInvoiceHtml(inv, EMPTY_COMPANY);
    expect(html).toContain(COMPANY_GSTIN_WARNING.replace(">", "&gt;"));
    expect(html).not.toMatch(/\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z\d]{2}/);
  });

  it("exports every line to CSV and the sheet model", () => {
    const csv = buildInvoiceCsv(inv, company);
    for (let i = 1; i <= 40; i++) expect(csv).toContain(`"Service line ${i}"`);
    expect(buildInvoiceSheetModel(inv, company)).toBeTruthy();
  });
});
