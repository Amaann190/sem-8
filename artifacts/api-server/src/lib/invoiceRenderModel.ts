import type { CompanySettings } from "./companySettings";
import {
  computeDocumentTotals,
  resolveGstType,
  round2,
  toMoney,
  type DocumentTotals,
  type GstType,
} from "./money";

/**
 * One place that turns an invoice (a stored row or an export request body) into what the HTML and Excel
 * renderers print: per-line tax, discount before tax, totals from the shared totals rule, issuer and bank
 * details from the company settings only, and no fallback client GSTIN or placeholder issuer.
 */
export const COMPANY_GSTIN_WARNING = "Company GSTIN not set: Settings > Company";

export interface InvoiceRenderModel {
  number: string;
  invoiceDate: string | null;
  invoiceType: "TAX_INVOICE" | "PROFORMA";
  currency: string;
  clientName: string;
  clientAddress: string;
  placeOfSupply: string;
  /** "" when the client has none; renderers print "Unregistered". */
  clientGstin: string;
  company: CompanySettings;
  gstType: GstType;
  totals: DocumentTotals;
  /** Gross total rounded to the nearest rupee (printed as Gross Amount) and the round-off that gives. */
  grossRounded: number;
  roundOff: number;
}

function parseItems(raw: unknown): any[] {
  let items = raw;
  if (typeof items === "string") {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  return Array.isArray(items) ? items : [];
}

export function buildInvoiceRenderModel(inv: any, company: CompanySettings): InvoiceRenderModel {
  const placeOfSupply = String(inv.placeOfSupply || inv.clientState || "").trim();
  const clientGstin = String(inv.clientGstin || "").trim().toUpperCase();
  const requested = inv.gstType ? String(inv.gstType) : null;
  const gstType = resolveGstType({
    companyState: company.state,
    companyStateCode: company.stateCode,
    companyGstin: company.gstin,
    placeOfSupply,
    clientGstin,
    requested,
  });

  const items = parseItems(inv.lineItems ?? inv.items);
  let totals: DocumentTotals;
  try {
    totals = computeDocumentTotals({
      items,
      discount: inv.discount,
      discountType: inv.discountType,
      gstType,
    });
  } catch {
    // Invalid numbers in an export request: print what is stored rather than failing the download.
    totals = computeDocumentTotals({ items: [], gstType });
  }

  // A stored invoice without line items (legacy rows) prints its stored totals instead of an invented line.
  if (items.length === 0 && (inv.total != null || inv.subtotal != null)) {
    const subtotal = toMoney(inv.subtotal);
    const discountAmount = toMoney(inv.discountAmount ?? 0);
    const taxAmount = toMoney(inv.taxAmount);
    totals = {
      ...totals,
      subtotal,
      discountAmount,
      taxable: round2(subtotal - discountAmount),
      taxAmount,
      cgst: toMoney(inv.cgstAmount),
      sgst: toMoney(inv.sgstAmount),
      igst: toMoney(inv.igstAmount),
      total: toMoney(inv.total),
    };
  }

  const grossRounded = Math.round(totals.total);
  return {
    number: String(inv.number || inv.invoiceNumber || ""),
    invoiceDate: inv.invoiceDate ? String(inv.invoiceDate).split("T")[0] : null,
    invoiceType: inv.invoiceType === "PROFORMA" ? "PROFORMA" : "TAX_INVOICE",
    currency: String(inv.currency || "INR"),
    clientName: String(inv.clientName || ""),
    clientAddress: [inv.billingAddress || inv.clientAddress, inv.clientCity, inv.clientState, inv.clientPostalCode]
      .filter(Boolean)
      .map(String)
      .join(", "),
    placeOfSupply,
    clientGstin,
    company,
    gstType,
    totals,
    grossRounded,
    roundOff: round2(grossRounded - totals.total),
  };
}
