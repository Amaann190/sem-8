export const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  DRAFT:    { label: "Draft",    className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
  SENT:     { label: "Sent",     className: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  APPROVED: { label: "Approved", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  REJECTED: { label: "Rejected", className: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
  EXPIRED:  { label: "Expired",  className: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
};

export const GST_RATES = [0, 5, 12, 18, 28];
export const CURRENCY_SYMBOLS: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };

export interface QuotationLineItem {
  itemName: string;
  description?: string;
  hsnSac?: string;
  taxPercent: number;
  qty: number;
  unitPrice: number;
}

export interface QuotationFormValues {
  number: string;
  currency: string;
  clientId: string;
  clientPhone: string;
  clientEmail: string;
  clientGstin: string;
  clientAddress: string;
  clientCity: string;
  clientState: string;
  clientPostalCode: string;
  lineItems: QuotationLineItem[];
  discount: number;
  discountType: "AMOUNT" | "PERCENT";
  validUntil: string;
  notes: string;
  termsAndConditions: string;
  signatureText: string;
}

export type QuotationRow = {
  id: string;
  number?: string | null;
  clientId?: string | null;
  clientName?: string | null;
  status?: string | null;
  total?: number | null;
  validUntil?: string | null;
  createdAt?: string | null;
};
