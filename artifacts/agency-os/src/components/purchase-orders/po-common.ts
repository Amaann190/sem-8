import type { PurchaseOrder, PurchaseOrderInput } from "@workspace/api-client-react";

export const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  DRAFT:              { label: "Draft",              className: "bg-slate-100 text-slate-700 dark:bg-slate-900/50 dark:text-slate-400" },
  SENT:               { label: "Sent",               className: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400" },
  APPROVED:           { label: "Approved",           className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400" },
  ORDERED:            { label: "Ordered",            className: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-400" },
  PARTIALLY_RECEIVED: { label: "Partially Received", className: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400" },
  RECEIVED:           { label: "Received",           className: "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-400" },
  CANCELLED:          { label: "Cancelled",          className: "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400" },
};

/** Statuses a person may pick by hand. RECEIVED and PARTIALLY_RECEIVED are set only by logging a receipt (the server refuses them otherwise). */
export const MANUAL_STATUSES = ["DRAFT", "SENT", "APPROVED", "ORDERED", "CANCELLED"] as const;

/** The status options for a PO: the manual ones, plus its current status when that is a receipt-only one. */
export function statusOptions(current?: string | null): string[] {
  // A received order is a purchase on record: it can only be cancelled.
  if (current === "RECEIVED" || current === "PARTIALLY_RECEIVED") return [current, "CANCELLED"];
  const list: string[] = [...MANUAL_STATUSES];
  if (current && !list.includes(current)) list.push(current);
  return list;
}

/** The vendor fields a purchase order needs. */
export interface PoVendor { id: string; name: string; contactPerson?: string | null; phone?: string | null; email?: string | null; state?: string | null; gstin?: string | null }

export const GST_RATES = [0, 5, 12, 18, 28];

export type LineItem = { description: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number };
export type POFormData = Omit<PurchaseOrderInput, "lineItems"> & { lineItems: LineItem[]; number?: string };

/** Statuses that count as real purchases in the KPI cards (never DRAFT or CANCELLED). */
export const COUNTED_STATUSES = new Set(["SENT", "APPROVED", "ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"]);

/** ITC counts only on RECEIVED orders marked ITC-eligible (the server stores `itcEligible` as the text "true" / "false"). */
export const isItcClaimable = (po: Pick<PurchaseOrder, "status" | "itcEligible">) =>
  po.status === "RECEIVED" && String(po.itcEligible) === "true";

/** A receipt can be logged on an order that is sent, approved or ordered (not draft, cancelled or already received). */
export const canLogReceipt = (po: Pick<PurchaseOrder, "status">) =>
  po.status === "SENT" || po.status === "APPROVED" || po.status === "ORDERED" || po.status === "PARTIALLY_RECEIVED";

export const BLANK_LINE: LineItem = { description: "", hsnSac: "", qty: 1, unitPrice: 0, taxPercent: 18 };
