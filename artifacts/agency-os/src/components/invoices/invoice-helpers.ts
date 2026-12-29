import { todayIST } from "@/lib/ist";
export { amountInWords as amountToWords, currencySymbol as sym } from "@/lib/money";

export const CURRENCY_SYMBOL: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };

export const STATUS_CONFIG: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline"; className: string }> = {
  DRAFT: { label: "Draft", variant: "secondary", className: "" },
  SENT: { label: "Sent", variant: "outline", className: "border-blue-300 text-blue-700 dark:border-blue-700 dark:text-blue-300" },
  VIEWED: { label: "Viewed", variant: "outline", className: "border-indigo-300 text-indigo-700 dark:border-indigo-700 dark:text-indigo-300" },
  PAID: { label: "Paid", variant: "default", className: "bg-emerald-700 border-emerald-700 text-white" },
  OVERDUE: { label: "Overdue", variant: "destructive", className: "" },
  CANCELLED: { label: "Cancelled", variant: "outline", className: "border-rose-300 bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-300" },
};

export interface LineItem { description: string; hsnSac: string; taxPercent: number; qty: number; unitPrice: number; }

/**
 * Form values of the invoice builder. Issuer, bank, GSTIN and logo are NOT part of the form:
 * they come from the company settings (Settings > Company) on every print and export.
 */
export interface BuilderForm {
  invoiceNumber: string; invoiceDate: string; dueDate: string;
  currency: string; gstType: string;
  clientId: string; clientPhone: string; clientGstin: string;
  clientAddress: string; clientCity: string; clientPostalCode: string; clientState: string;
  clientEmail: string; clientPan: string;
  lineItems: LineItem[];
  discount: number; discountType: string;
  termsAndConditions: string; notes: string;
}

/**
 * Why an invoice cannot be cancelled right now, or null when it can. The API refuses to cancel an invoice that has
 * payments (409 HAS_PAYMENTS), so the UI explains it instead of offering a button that fails.
 */
export function cancelBlockedReason(inv: { status?: string | null; paymentStatus?: string | null; paidAmount?: unknown }): string | null {
  if (inv.status === "DRAFT" || inv.status === "CANCELLED") return null;
  // The recorded money decides when it is known: a "Partially Paid" label with no payment does not block.
  const paid = inv.paidAmount === null || inv.paidAmount === undefined ? NaN : Number(inv.paidAmount);
  const hasPayments = Number.isFinite(paid)
    ? paid > 0
    : inv.status === "PAID" || inv.paymentStatus === "PAID" || inv.paymentStatus === "PARTIALLY_PAID" || inv.paymentStatus === "PARTIAL";
  return hasPayments ? "Reverse the payments first" : null;
}

/** Days an issued tax invoice with money still due is past its due date (0 = not overdue). */
export function overdueDays(
  inv: { status?: string | null; invoiceType?: string | null; dueDate?: string | null; total?: unknown; paidAmount?: unknown; balanceDue?: unknown },
  today: string = todayIST(),
): number {
  const status = inv.status ?? "DRAFT";
  if (status === "DRAFT" || status === "CANCELLED" || status === "PAID" || inv.invoiceType === "PROFORMA" || !inv.dueDate) return 0;
  const balance = inv.balanceDue ?? (Number(inv.total) || 0) - (Number(inv.paidAmount) || 0);
  if (!(Number(balance) > 0)) return 0;
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${inv.dueDate.slice(0, 10)}T00:00:00Z`)) / 86400000;
  return days > 0 ? Math.round(days) : 0;
}
