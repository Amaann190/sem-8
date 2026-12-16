// The ONE suite for @workspace/money (the shared totals rule), plus parity checks that the server
// and the web app, which are thin adapters over it, return exactly the same numbers.
import { describe, expect, it } from "vitest";
import {
  MoneyError as CoreMoneyError,
  allocatePaise,
  computeCore,
  divRound,
  round2,
  round3,
  sumPaise,
  toPaise,
  toScaledInt,
  type CoreLine,
} from "@workspace/money";
import { computeDocumentTotals, MoneyError as ServerMoneyError, round2 as serverRound2 } from "../../artifacts/api-server/src/lib/money";
import { computeTotals, round2 as clientRound2 } from "../../artifacts/agency-os/src/lib/money";

/** Deterministic PRNG so a failure can be reproduced. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const paise = (n: number) => Math.round(n * 100);

describe("exact decimal rounding", () => {
  it("rounds half away from zero on the decimal text (QA S1 cases)", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(6535.305)).toBe(6535.31);
    expect(round2(6707.625)).toBe(6707.63);
    expect(round3(1.0005)).toBe(1.001);
    expect(round2(Number.NaN)).toBe(0);
    expect(round2(Infinity)).toBe(0);
    expect(Object.is(round2(-0.001), 0)).toBe(true);
  });

  it("scales text, exponents and tiny values", () => {
    expect(toScaledInt("1,234.5", 2)).toBe(123450n);
    expect(toScaledInt(1e-7, 2)).toBe(0n);
    expect(toScaledInt(0.004, 2)).toBe(0n);
    expect(toScaledInt(0.005, 2)).toBe(1n);
    expect(toScaledInt(0.0004, 2)).toBe(0n);
    expect(toScaledInt(1.5e3, 2)).toBe(150000n);
    expect(toScaledInt("-12.345", 2)).toBe(-1235n);
    expect(toScaledInt("abc", 2)).toBe(0n);
    expect(toScaledInt(null, 2)).toBe(0n);
    expect(toPaise(99.995)).toBe(10000);
  });

  it("divRound is half away from zero", () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(4n, 3n)).toBe(1n);
  });

  it("sums in paise without drift", () => {
    expect(sumPaise([0.1, 0.2, 0.3])).toBe(0.6);
    expect(sumPaise(Array.from({ length: 1000 }, () => 0.01))).toBe(10);
  });
});

describe("largest-remainder allocation", () => {
  it("always adds up to the discount and favours the biggest remainder, ties to the earlier line", () => {
    expect(allocatePaise(100, [100, 100, 100])).toEqual([34, 33, 33]);
    expect(allocatePaise(1, [100, 100, 100])).toEqual([1, 0, 0]);
    expect(allocatePaise(25000, [200000, 50000])).toEqual([20000, 5000]);
    expect(allocatePaise(5, [0, 0])).toEqual([0, 0]);
    expect(allocatePaise(0, [10, 20])).toEqual([0, 0]);
  });
  it("never gives a zero-value line anything", () => {
    expect(allocatePaise(7, [0, 10, 0, 10])).toEqual([0, 4, 0, 3]);
  });
});

const line = (over: Partial<CoreLine> = {}): CoreLine => ({
  qty: 1, unitPrice: 0, taxPercent: 0, discount: 0, discountType: "AMOUNT", ...over,
});

describe("computeCore: QA hand calculations", () => {
  it("S1: 10.5 x 622.41 is 6535.31 and 17.31 x 387.5 is 6707.63", () => {
    expect(computeCore({ lines: [line({ qty: 10.5, unitPrice: 622.41 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "NONE" }).subtotal).toBe(6535.31);
    expect(computeCore({ lines: [line({ qty: 17.31, unitPrice: 387.5 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "NONE" }).subtotal).toBe(6707.63);
  });

  it("check (a): 2 x 1000 @18% + 1 x 500 @0%, 10% invoice discount", () => {
    const r = computeCore({
      lines: [line({ qty: 2, unitPrice: 1000, taxPercent: 18 }), line({ qty: 1, unitPrice: 500, taxPercent: 0 })],
      invoiceDiscount: 10, invoiceDiscountType: "PERCENT", taxMode: "CGST_SGST", strict: true,
    });
    expect(r.subtotal).toBe(2500);
    expect(r.invoiceDiscount).toBe(250);
    expect(r.lines.map((l) => l.invoiceDiscountShare)).toEqual([200, 50]);
    expect(r.taxable).toBe(2250);
    expect(r.taxAmount).toBe(324);
    expect(r.cgst).toBe(162);
    expect(r.sgst).toBe(162);
    expect(r.igst).toBe(0);
    expect(r.total).toBe(2574);
  });

  it("check (a3): inter-state is all IGST", () => {
    const r = computeCore({ lines: [line({ unitPrice: 1000, taxPercent: 18 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "IGST" });
    expect([r.igst, r.cgst, r.sgst, r.total]).toEqual([180, 0, 0, 1180]);
  });

  it("splits an odd tax paisa as CGST rounded up, SGST the rest", () => {
    const r = computeCore({ lines: [line({ unitPrice: 0.05, taxPercent: 18 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "CGST_SGST" });
    expect(r.taxAmount).toBe(0.01);
    expect(r.cgst + r.sgst).toBeCloseTo(0.01, 10);
    expect([r.cgst, r.sgst]).toEqual([0.01, 0]);
  });

  it("an odd invoice discount is spread by largest remainder", () => {
    const r = computeCore({
      lines: [line({ unitPrice: 33.33, taxPercent: 18 }), line({ unitPrice: 33.33, taxPercent: 18 }), line({ unitPrice: 33.34, taxPercent: 18 })],
      invoiceDiscount: 0.5, invoiceDiscountType: "AMOUNT", taxMode: "CGST_SGST", strict: true,
    });
    const shares = r.lines.map((l) => paise(l.invoiceDiscountShare));
    expect(shares.reduce((a, b) => a + b, 0)).toBe(50);
    expect(shares).toEqual([17, 16, 17]);
  });

  it("strict mode rejects over-discounts, loose mode clamps them", () => {
    const base = { lines: [line({ unitPrice: 100, discount: 150 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT" as const, taxMode: "NONE" as const };
    expect(() => computeCore({ ...base, strict: true })).toThrow(CoreMoneyError);
    expect(computeCore({ ...base }).lines[0].lineDiscount).toBe(100);
    expect(() => computeCore({ ...base, lines: [line({ unitPrice: 100, discount: 101, discountType: "PERCENT" })], strict: true })).toThrow(/100%/);
    expect(() => computeCore({ lines: [line({ unitPrice: 100 })], invoiceDiscount: 101, invoiceDiscountType: "AMOUNT", taxMode: "NONE", strict: true })).toThrow(/larger/);
    expect(computeCore({ lines: [line({ unitPrice: 100 })], invoiceDiscount: 101, invoiceDiscountType: "AMOUNT", taxMode: "NONE" }).total).toBe(0);
  });

  it("handles no lines and zero quantity", () => {
    const r = computeCore({ lines: [], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "CGST_SGST" });
    expect(r.total).toBe(0);
    expect(computeCore({ lines: [line({ qty: 0, unitPrice: 500, taxPercent: 18 })], invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "CGST_SGST" }).total).toBe(0);
  });
});

describe("adapters agree with the core and with QA", () => {
  const items = [
    { description: "A", qty: 2, unitPrice: 1000, taxPercent: 18 },
    { description: "B", qty: 1, unitPrice: 500, taxPercent: 0 },
  ];

  it("server (a): ignores nothing it should not, gives 2574", () => {
    const t = computeDocumentTotals({ items, discount: 10, discountType: "PERCENT", gstType: "CGST_SGST", defaultTaxPercent: 18 });
    expect([t.subtotal, t.discountAmount, t.taxAmount, t.cgst, t.sgst, t.igst, t.total]).toEqual([2500, 250, 324, 162, 162, 0, 2574]);
    expect(t.lines.map((l) => l.taxPercent)).toEqual([18, 0]);
  });

  it("server and client both give 6535.31 for 10.5 x 622.41 and 6707.63 for 17.31 x 387.5", () => {
    for (const [qty, price, want] of [[10.5, 622.41, 6535.31], [17.31, 387.5, 6707.63]] as const) {
      expect(computeDocumentTotals({ items: [{ qty, unitPrice: price, taxPercent: 0 }], gstType: "NONE" }).total).toBe(want);
      expect(computeTotals({ lines: [{ qty, unitPrice: price, taxPercent: 0 }] }).total).toBe(want);
    }
    expect(serverRound2(6535.305)).toBe(6535.31);
    expect(clientRound2(6535.305)).toBe(6535.31);
  });

  it("the server still validates and the client still clamps", () => {
    expect(() => computeDocumentTotals({ items: [{ qty: 1, unitPrice: 10, discount: 20 }], gstType: "NONE" })).toThrow(ServerMoneyError);
    expect(() => computeDocumentTotals({ items: [{ qty: -1, unitPrice: 10 }] })).toThrow(/cannot be below 0/);
    expect(computeTotals({ lines: [{ qty: 1, unitPrice: 10, discount: 20 }] }).total).toBe(0);
  });
});

describe("fuzz: 20,000 random documents", () => {
  it("line sums equal the totals, discount parts equal the discount exactly, server equals client equals core", () => {
    const rand = mulberry32(20261216);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
    const rates = [0, 0, 5, 12, 12.5, 18, 18, 28, 3.075, 0.1];
    let withInvoiceDiscount = 0;
    let halfPaiseProducts = 0;

    for (let n = 0; n < 20000; n++) {
      const count = 1 + Math.floor(rand() * 6);
      const lines: CoreLine[] = [];
      for (let i = 0; i < count; i++) {
        const qty = rand() < 0.4 ? Math.floor(rand() * 20) : Math.round(rand() * 20000) / 1000;
        const unitPrice = rand() < 0.2 ? Math.round(rand() * 5_000_000) / 1000 : Math.round(rand() * 2_000_000) / 100;
        const subtotalGuess = qty * unitPrice;
        const percent = rand() < 0.4;
        const discountKind = rand() < 0.5 ? (percent ? "PERCENT" : "AMOUNT") : "AMOUNT";
        const discount = rand() < 0.5 ? 0 : discountKind === "PERCENT" ? Math.round(rand() * 10000) / 100 : Math.floor(subtotalGuess * rand() * 0.9 * 100) / 100;
        lines.push({ qty, unitPrice, taxPercent: pick(rates), discount, discountType: discountKind });
      }
      const noInv = computeCore({ lines, invoiceDiscount: 0, invoiceDiscountType: "AMOUNT", taxMode: "CGST_SGST", strict: true });
      const baseSum = noInv.lines.reduce((a, l) => a + paise(l.beforeInvoiceDiscount), 0) / 100;
      const invKind = rand() < 0.5 ? "PERCENT" : "AMOUNT";
      const invDiscount = rand() < 0.3 ? 0 : invKind === "PERCENT" ? Math.round(rand() * 10000) / 100 : Math.floor(baseSum * rand() * 100) / 100;
      const taxMode = pick(["CGST_SGST", "IGST", "NONE"] as const);

      const core = computeCore({ lines, invoiceDiscount: invDiscount, invoiceDiscountType: invKind, taxMode, strict: true });
      if (core.invoiceDiscount > 0) withInvoiceDiscount++;

      // independent product check: qty (thousandths) x price (paise) / 1000, half up
      lines.forEach((l, i) => {
        // price text has at most 3 decimals: read it as thousandths and round half up to paise by hand
        const priceMilli = BigInt(l.unitPrice.toFixed(3).replace(".", ""));
        const pricePaise = (priceMilli + 5n) / 10n;
        const exact = BigInt(Math.round(l.qty * 1000)) * pricePaise;
        if (exact % 1000n === 500n) halfPaiseProducts++;
        const want = (2n * exact + 1000n) / 2000n;
        expect(paise(core.lines[i].lineSubtotal)).toBe(Number(want));
      });

      const sum = (pick: (l: (typeof core.lines)[number]) => number) => core.lines.reduce((a, l) => a + paise(pick(l)), 0);
      expect(paise(core.subtotal)).toBe(sum((l) => l.lineSubtotal));
      expect(paise(core.lineDiscountTotal)).toBe(sum((l) => l.lineDiscount));
      expect(paise(core.taxable)).toBe(sum((l) => l.taxable));
      expect(paise(core.taxAmount)).toBe(sum((l) => l.taxAmount));
      expect(paise(core.cgst)).toBe(sum((l) => l.cgst));
      expect(paise(core.sgst)).toBe(sum((l) => l.sgst));
      expect(paise(core.igst)).toBe(sum((l) => l.igst));
      expect(sum((l) => l.invoiceDiscountShare)).toBe(paise(core.invoiceDiscount));
      expect(paise(core.cgst) + paise(core.sgst) + paise(core.igst)).toBe(paise(core.taxAmount));
      expect(paise(core.total)).toBe(paise(core.taxable) + paise(core.taxAmount));
      expect(paise(core.discountAmount)).toBe(paise(core.lineDiscountTotal) + paise(core.invoiceDiscount));
      expect(paise(core.subtotal) - paise(core.discountAmount)).toBe(paise(core.taxable));
      for (const l of core.lines) {
        expect(l.taxable).toBeGreaterThanOrEqual(0);
        expect(paise(l.taxable)).toBe(paise(l.beforeInvoiceDiscount) - paise(l.invoiceDiscountShare));
      }

      // the server and the client adapters run the same code on the same inputs
      const gstType = taxMode;
      const server = computeDocumentTotals({
        items: lines.map((l) => ({ ...l })),
        discount: invDiscount,
        discountType: invKind,
        gstType,
      });
      const client = computeTotals({
        lines: lines.map((l) => ({ ...l })),
        discount: invDiscount,
        discountType: invKind,
        interState: taxMode === "IGST",
        defaultTaxPercent: 0,
      });
      expect(server.total).toBe(core.total);
      expect(server.taxAmount).toBe(core.taxAmount);
      expect(server.discountAmount).toBe(core.discountAmount);
      if (taxMode !== "NONE") {
        expect(client.total).toBe(server.total);
        expect(client.tax).toBe(server.taxAmount);
        expect(client.cgst).toBe(server.cgst);
        expect(client.sgst).toBe(server.sgst);
        expect(client.igst).toBe(server.igst);
        expect(client.discount).toBe(server.discountAmount);
        expect(client.taxable).toBe(server.taxable);
        client.lines.forEach((l, i) => {
          expect(l.tax).toBe(server.lines[i].taxAmount);
          expect(l.discountShare).toBe(server.lines[i].invoiceDiscountShare);
        });
      }
    }
    // the generator really exercised the hard cases
    expect(withInvoiceDiscount).toBeGreaterThan(5000);
    expect(halfPaiseProducts).toBeGreaterThan(50);
  });
});
