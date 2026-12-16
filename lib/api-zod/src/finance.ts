/**
 * Hand-written Phase 4 finance contracts (settings/company, GST summary, document totals).
 * Kept outside `generated/` because the orval output is regenerated from openapi.yaml.
 */
import * as zod from "zod";

const money = zod.number();

export const CompanySettingsResponse = zod.object({
  legalName: zod.string(),
  address: zod.string(),
  city: zod.string(),
  state: zod.string(),
  stateCode: zod.string(),
  pincode: zod.string(),
  gstin: zod.string(),
  pan: zod.string(),
  email: zod.string(),
  phone: zod.string(),
  website: zod.string(),
  logoUrl: zod.string(),
  bankName: zod.string(),
  bankAccountName: zod.string(),
  bankAccountNumber: zod.string(),
  ifsc: zod.string(),
  upiId: zod.string(),
});

/** PUT body: every key optional; a missing key is unchanged and "" clears the value. */
export const CompanySettingsUpdateBody = CompanySettingsResponse.partial();

export const GstHead = zod.object({
  cgst: money,
  sgst: money,
  igst: money,
  total: money,
  taxable: money,
  count: zod.number().int(),
});

export const GstSummaryQuery = zod.object({
  period: zod
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/i, "period must be YYYY-MM or YYYY-Qn")
    .optional(),
});

export const GstSummaryResponse = zod.object({
  period: zod.string(),
  from: zod.string(),
  to: zod.string(),
  output: GstHead,
  itc: GstHead,
  net: zod.object({ cgst: money, sgst: money, igst: money, total: money }),
});

/** A line item as sent by the client. Totals are never accepted: the server computes them. */
export const FinanceLineItemInput = zod.object({
  description: zod.string().min(1),
  hsnSac: zod.string().nullish(),
  qty: zod.number().nonnegative().optional(),
  unitPrice: zod.number().nonnegative(),
  taxPercent: zod.number().min(0).max(100).optional(),
  discount: zod.number().nonnegative().optional(),
  discountType: zod.enum(["FIXED", "PERCENT", "AMOUNT"]).optional(),
});

export const InvoiceCancelBody = zod.object({ reason: zod.string().min(3).max(500) });
