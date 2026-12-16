import { describe, it, expect } from "vitest";
import {
  fullInvoiceSchema,
  projectSchema,
  settingsSchema,
  isPastDate,
} from "../../artifacts/agency-os/src/lib/validations";

const line = { description: "UI/UX Design", quantity: 2, rate: 1500, gstRate: 18 };

describe("fullInvoiceSchema", () => {
  const base = { clientId: "c1", currency: "INR" as const, gstRate: 18, lineItems: [line] };

  it("accepts a valid invoice and coerces numeric strings", () => {
    const r = fullInvoiceSchema.safeParse({ ...base, gstRate: "18", lineItems: [{ ...line, quantity: "2" }] });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.gstRate).toBe(18);
      expect(r.data.lineItems[0].quantity).toBe(2);
    }
  });
  it("requires at least one line item", () => {
    const r = fullInvoiceSchema.safeParse({ ...base, lineItems: [] });
    expect(r.success).toBe(false);
  });
  it("rejects a GST rate above 100 and negative rates", () => {
    expect(fullInvoiceSchema.safeParse({ ...base, gstRate: 101 }).success).toBe(false);
    expect(fullInvoiceSchema.safeParse({ ...base, lineItems: [{ ...line, rate: -1 }] }).success).toBe(false);
  });
  it("rejects an unknown currency", () => {
    expect(fullInvoiceSchema.safeParse({ ...base, currency: "XXX" }).success).toBe(false);
  });
});

describe("projectSchema", () => {
  const valid = { name: "Website Redesign", clientId: "client-1", status: "IN_PROGRESS" as const };
  it("accepts a valid project and bounds progress to 0-100", () => {
    expect(projectSchema.safeParse(valid).success).toBe(true);
    expect(projectSchema.safeParse({ ...valid, progress: 101 }).success).toBe(false);
    expect(projectSchema.safeParse({ ...valid, progress: -1 }).success).toBe(false);
  });
  it("requires a name of at least two characters and a client", () => {
    expect(projectSchema.safeParse({ ...valid, name: "A" }).success).toBe(false);
    expect(projectSchema.safeParse({ ...valid, clientId: "" }).success).toBe(false);
  });
});

describe("settingsSchema", () => {
  it("bounds the session timeout", () => {
    const ok = { companyName: "Acme", defaultGstRate: 18, sessionTimeoutMin: 60 };
    expect(settingsSchema.safeParse(ok).success).toBe(true);
    expect(settingsSchema.safeParse({ ...ok, sessionTimeoutMin: 5 }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...ok, sessionTimeoutMin: 1000 }).success).toBe(false);
  });
});

describe("isPastDate", () => {
  it("treats yesterday as past and today/tomorrow as not past", () => {
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const day = 86_400_000;
    const now = Date.now();
    expect(isPastDate(fmt(new Date(now - 2 * day)))).toBe(true);
    expect(isPastDate(fmt(new Date(now)))).toBe(false);
    expect(isPastDate(fmt(new Date(now + 2 * day)))).toBe(false);
    expect(isPastDate(null)).toBe(false);
  });
});
