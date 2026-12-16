import { describe, expect, it } from "vitest";
import {
  MoneyError,
  computeDocumentTotals,
  financialYearOf,
  resolveGstType,
  round2,
  stateCodeOf,
  sumMoney,
  toMoney,
} from "../../artifacts/api-server/src/lib/money";

describe("round2 / toMoney", () => {
  it("rounds half away from zero on decimal text, not on binary floats", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });

  it("parses numeric strings returned by Postgres", () => {
    expect(toMoney("1234.50")).toBe(1234.5);
    expect(toMoney(null)).toBe(0);
    expect(toMoney(undefined, 7)).toBe(7);
  });

  it("sums without float drift", () => {
    expect(sumMoney([0.1, 0.2, 0.3])).toBe(0.6);
  });
});

describe("computeDocumentTotals", () => {
  it("charges tax per line at the line's own rate", () => {
    const t = computeDocumentTotals({
      gstType: "CGST_SGST",
      items: [
        { description: "A", qty: 1, unitPrice: 1000, taxPercent: 18 },
        { description: "B", qty: 2, unitPrice: 500, taxPercent: 5 },
      ],
    });
    expect(t.lines[0].taxAmount).toBe(180);
    expect(t.lines[1].taxAmount).toBe(50);
    expect(t.taxAmount).toBe(230);
    expect(t.subtotal).toBe(2000);
    expect(t.total).toBe(2230);
  });

  it("respects a 0% tax rate instead of falling back to 18%", () => {
    const t = computeDocumentTotals({
      gstType: "CGST_SGST",
      items: [{ description: "Exempt", qty: 3, unitPrice: 100, taxPercent: 0 }],
    });
    expect(t.lines[0].taxPercent).toBe(0);
    expect(t.taxAmount).toBe(0);
    expect(t.total).toBe(300);
  });

  it("uses the default rate only when no rate is given", () => {
    const t = computeDocumentTotals({ gstType: "IGST", items: [{ description: "x", qty: 1, unitPrice: 100 }] });
    expect(t.lines[0].taxPercent).toBe(18);
    expect(t.igst).toBe(18);
  });

  it("applies line discounts before tax", () => {
    const t = computeDocumentTotals({
      gstType: "CGST_SGST",
      items: [{ description: "A", qty: 1, unitPrice: 1000, taxPercent: 18, discount: 10, discountType: "PERCENT" }],
    });
    expect(t.lines[0].lineDiscount).toBe(100);
    expect(t.lines[0].taxable).toBe(900);
    expect(t.taxAmount).toBe(162);
    expect(t.total).toBe(1062);
  });

  it("spreads an invoice discount pro-rata over the lines before tax and the shares add up exactly", () => {
    const t = computeDocumentTotals({
      gstType: "CGST_SGST",
      discount: 100,
      discountType: "AMOUNT",
      items: [
        { description: "A", qty: 1, unitPrice: 600, taxPercent: 18 },
        { description: "B", qty: 1, unitPrice: 300, taxPercent: 5 },
        { description: "C", qty: 1, unitPrice: 100, taxPercent: 0 },
      ],
    });
    expect(t.lines.map((l) => l.invoiceDiscountShare)).toEqual([60, 30, 10]);
    expect(round2(t.lines.reduce((s, l) => s + l.invoiceDiscountShare, 0))).toBe(100);
    expect(t.taxable).toBe(900);
    // 540 * 18% + 270 * 5% + 90 * 0%
    expect(t.taxAmount).toBe(110.7);
    expect(t.total).toBe(1010.7);
  });

  it("allocates an odd discount with largest remainder so no paisa is lost", () => {
    const t = computeDocumentTotals({
      gstType: "NONE",
      discount: 1,
      items: [
        { description: "A", qty: 1, unitPrice: 100, taxPercent: 0 },
        { description: "B", qty: 1, unitPrice: 100, taxPercent: 0 },
        { description: "C", qty: 1, unitPrice: 100, taxPercent: 0 },
      ],
    });
    expect(round2(t.lines.reduce((s, l) => s + l.invoiceDiscountShare, 0))).toBe(1);
    expect(t.invoiceDiscount).toBe(1);
    expect(t.total).toBe(299);
  });

  it("splits tax into CGST + SGST for intra-state and puts it all in IGST for inter-state", () => {
    const items = [{ description: "A", qty: 1, unitPrice: 1000, taxPercent: 18 }];
    const intra = computeDocumentTotals({ gstType: "CGST_SGST", items });
    expect(intra.cgst).toBe(90);
    expect(intra.sgst).toBe(90);
    expect(intra.igst).toBe(0);
    const inter = computeDocumentTotals({ gstType: "IGST", items });
    expect(inter.cgst).toBe(0);
    expect(inter.sgst).toBe(0);
    expect(inter.igst).toBe(180);
  });

  it("keeps CGST + SGST equal to the tax on an odd paisa amount", () => {
    const t = computeDocumentTotals({ gstType: "CGST_SGST", items: [{ description: "A", qty: 1, unitPrice: 0.05, taxPercent: 18 }] });
    expect(round2(t.cgst + t.sgst)).toBe(t.taxAmount);
  });

  it("totals are the sum of rounded lines", () => {
    const t = computeDocumentTotals({
      gstType: "IGST",
      items: Array.from({ length: 3 }, (_, i) => ({ description: `L${i}`, qty: 1, unitPrice: 33.33, taxPercent: 18 })),
    });
    expect(t.lines[0].taxAmount).toBe(6);
    expect(t.taxAmount).toBe(round2(t.lines.reduce((s, l) => s + l.taxAmount, 0)));
    expect(t.total).toBe(round2(t.lines.reduce((s, l) => s + l.lineTotal, 0)));
  });

  it("ignores any client supplied totals", () => {
    const t = computeDocumentTotals({
      gstType: "IGST",
      items: [{ description: "A", qty: 1, unitPrice: 100, taxPercent: 18, amount: 1, total: 1, taxAmount: 9999 } as any],
    });
    expect(t.total).toBe(118);
  });

  it("rejects negative amounts, rates above 100 and a discount larger than the base", () => {
    expect(() => computeDocumentTotals({ items: [{ description: "A", qty: 1, unitPrice: -5 }] })).toThrow(MoneyError);
    expect(() => computeDocumentTotals({ items: [{ description: "A", qty: 1, unitPrice: 5, taxPercent: 101 }] })).toThrow(MoneyError);
    expect(() => computeDocumentTotals({ discount: 500, items: [{ description: "A", qty: 1, unitPrice: 100 }] })).toThrow(MoneyError);
    expect(() => computeDocumentTotals({ discount: 120, discountType: "PERCENT", items: [{ description: "A", qty: 1, unitPrice: 100 }] })).toThrow(MoneyError);
  });

  it("handles an empty item list", () => {
    const t = computeDocumentTotals({ items: [] });
    expect(t.total).toBe(0);
    expect(t.lines).toHaveLength(0);
  });
});

describe("resolveGstType", () => {
  it("is CGST + SGST when the place of supply is the company state", () => {
    expect(resolveGstType({ companyState: "Maharashtra", placeOfSupply: "Maharashtra" })).toBe("CGST_SGST");
    expect(resolveGstType({ companyStateCode: "27", clientGstin: "27AAAAA0000A1Z5" })).toBe("CGST_SGST");
  });

  it("is IGST for another state", () => {
    expect(resolveGstType({ companyState: "Maharashtra", placeOfSupply: "Karnataka" })).toBe("IGST");
    expect(resolveGstType({ companyGstin: "27AAAAA0000A1Z5", clientGstin: "29BBBBB1111B1Z5" })).toBe("IGST");
  });

  it("ignores a stale requested type when both states are known", () => {
    expect(resolveGstType({ companyState: "Maharashtra", placeOfSupply: "Maharashtra", requested: "IGST" })).toBe("CGST_SGST");
  });

  it("honours NONE, and falls back to the request when a state is unknown", () => {
    expect(resolveGstType({ companyState: "Maharashtra", placeOfSupply: "Karnataka", requested: "NONE" })).toBe("NONE");
    expect(resolveGstType({ requested: "IGST" })).toBe("IGST");
    expect(resolveGstType({})).toBe("CGST_SGST");
  });

  it("reads state codes from names, codes and GSTINs", () => {
    expect(stateCodeOf("Maharashtra")).toBe("27");
    expect(stateCodeOf("29")).toBe("29");
    expect(stateCodeOf("29ABCDE1234F1Z5")).toBe("29");
    expect(stateCodeOf("nowhere")).toBeNull();
  });
});

describe("financialYearOf", () => {
  it("runs April to March", () => {
    expect(financialYearOf("2026-04-01")).toBe("2026-27");
    expect(financialYearOf("2026-03-31")).toBe("2025-26");
    expect(financialYearOf("2027-01-15")).toBe("2026-27");
    expect(financialYearOf("2026-12-31")).toBe("2026-27");
  });
});
