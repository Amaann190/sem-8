/**
 * Thin aliases kept for the Phase 4 finance code, plus the one schema that is not part of the HTTP spec.
 * The shapes themselves come from openapi.yaml through ./generated/api (run `npm run codegen` to change them).
 */
import * as zod from "zod";
import {
  CancelInvoiceBody,
  GetCompanySettingsResponse,
  GetGstSummaryQueryParams,
  GetGstSummaryResponse,
  UpdateCompanySettingsBody,
} from "./generated/api";

export const CompanySettingsResponse = GetCompanySettingsResponse;
export const CompanySettingsUpdateBody = UpdateCompanySettingsBody;
export const GstHead = GetGstSummaryResponse.shape.output;
export const GstSummaryResponse = GetGstSummaryResponse;

export const GstSummaryQuery = GetGstSummaryQueryParams.extend({
  period: zod
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/i, "period must be YYYY-MM or YYYY-Qn")
    .optional(),
});

export const InvoiceCancelBody = CancelInvoiceBody.extend({ reason: zod.string().min(3).max(500) });

/** A line item as sent by the client. Totals are never accepted: the server computes them. Not an HTTP schema of its own. */
export const FinanceLineItemInput = zod.object({
  description: zod.string().min(1),
  hsnSac: zod.string().nullish(),
  qty: zod.number().nonnegative().optional(),
  unitPrice: zod.number().nonnegative(),
  taxPercent: zod.number().min(0).max(100).optional(),
  discount: zod.number().nonnegative().optional(),
  discountType: zod.enum(["FIXED", "PERCENT", "AMOUNT"]).optional(),
});

/** Optional body read by POST /attendance/check-in. Not in openapi.yaml so that the generated useCheckIn().mutate() takes no argument. */
export const CheckInBody = zod.object({
  workMode: zod.string().nullish(),
  locationNote: zod.string().nullish(),
});
