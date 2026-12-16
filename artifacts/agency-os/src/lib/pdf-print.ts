/**
 * PDF Print Utility & Reusable Letterhead Service
 * Opens a styled A4 print window and triggers the browser's Save as PDF dialog.
 * The issuer block (name, address, GSTIN, bank, logo) comes ONLY from the company settings
 * (`GET /api/settings/company`, see hooks/use-company-settings.ts). Nothing is hard-coded here.
 */

import { esc, sanitizeRichHtml, sym, fmt, amountToWords, safeHttpUrl, formatDocDate } from "./pdf-utils";
import { openSandboxedHtml } from "./secure-open";
import { toast } from "sonner";
export { esc, sanitizeRichHtml, sym, fmt, amountToWords, formatDocDate };
import { INVOICE_HEADER_BANNER_BASE64, INVOICE_STAMP_BASE64 } from "../templates/invoice-images-base64";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, companyAddressLine, type CompanySettings,
} from "../hooks/use-company-settings";
import { formatINR, resolveDocTotals, resolveInterState, toNumber } from "./money";

export interface LetterheadConfig {
  brandName: string;
  brandSubtitle: string;
  contactLine1: string;
  contactLine2: string;
  contactLine3: string;
  footerBarText: string;
  watermarkText: string;
  primaryColor: string;
  accentColor: string;
}

/** Neutral defaults: no issuer details at all. Real values come from `letterheadFromCompany`. */
export const DEFAULT_LETTERHEAD_CONFIG: LetterheadConfig = {
  brandName: "",
  brandSubtitle: "",
  contactLine1: "",
  contactLine2: "",
  contactLine3: "",
  footerBarText: "",
  watermarkText: "",
  primaryColor: "#3451FF",
  accentColor: "#e0e7ff",
};

/** Build the letterhead text from the company settings; empty fields are simply left out. */
export function letterheadFromCompany(company: CompanySettings): Partial<LetterheadConfig> {
  const gstin = company.gstin.trim();
  const contact = [company.email, company.phone, company.website].map((v) => v.trim()).filter(Boolean).join(" | ");
  const footer = [
    company.legalName.trim(),
    gstin ? `GSTIN: ${gstin}` : "",
    company.bankAccountNumber.trim() ? `A/C: ${company.bankAccountNumber.trim()}` : "",
    company.ifsc.trim() ? `IFSC: ${company.ifsc.trim()}` : "",
  ].filter(Boolean).join(" | ");
  return {
    brandName: company.legalName.trim(),
    contactLine1: companyAddressLine(company),
    contactLine2: [gstin ? `GSTIN/UIN: ${gstin}` : "", company.pan.trim() ? `PAN: ${company.pan.trim()}` : ""].filter(Boolean).join(" | "),
    contactLine3: contact,
    footerBarText: footer,
    watermarkText: company.legalName.trim(),
  };
}

// ─── Reusable Letterhead Renderers ────────────────────────────────────────────

export interface LetterheadRenderOptions {
  config?: Partial<LetterheadConfig>;
  /** Issuer details from `useCompanySettings`. */
  company?: CompanySettings | null;
  /** Tax documents (quotation, PO): show the visible warning while the company GSTIN is empty. */
  requireGstin?: boolean;
  thankYouNote?: string;
  customHeaderRight?: string;
}

function resolveLetterhead(options?: LetterheadRenderOptions): LetterheadConfig {
  const company = options?.company ?? null;
  return {
    ...DEFAULT_LETTERHEAD_CONFIG,
    ...(company ? letterheadFromCompany(company) : {}),
    ...options?.config,
  };
}

function gstinWarningHtml(options?: LetterheadRenderOptions): string {
  const company = options?.company ?? EMPTY_COMPANY;
  if (!options?.requireGstin || company.gstin.trim()) return "";
  return `<div style="color:#b91c1c;font-weight:800">${esc(COMPANY_GSTIN_WARNING)}</div>`;
}

/** Renders the top header block for the letterhead */
export function renderLetterheadHeader(options?: LetterheadRenderOptions): string {
  const cfg = resolveLetterhead(options);
  const logo = safeHttpUrl(options?.company?.logoUrl);
  const lines = [cfg.contactLine1, cfg.contactLine2, cfg.contactLine3].filter(Boolean);
  return `
    <div class="letterhead-header">
      <div class="header-content">
        <div class="brand-group">
          ${logo ? `<img src="${esc(logo)}" alt="${esc(cfg.brandName)}" style="height: 44px; max-width: 120px; object-fit: contain; display: block;" />` : ""}
          <div>
            <div class="brand-title" style="color: ${cfg.primaryColor}">${esc(cfg.brandName)}</div>
            ${cfg.brandSubtitle ? `<div class="brand-subtitle">${esc(cfg.brandSubtitle)}</div>` : ""}
          </div>
        </div>
        ${
          options?.customHeaderRight
            ? `<div class="contact-details">${options.customHeaderRight}</div>`
            : `<div class="contact-details">
                ${lines.map((l) => `<div>${esc(l)}</div>`).join("")}
                ${gstinWarningHtml(options)}
              </div>`
        }
      </div>
    </div>
  `;
}

/** Renders the bottom footer block for the letterhead */
export function renderLetterheadFooter(options?: LetterheadRenderOptions): string {
  const cfg = resolveLetterhead(options);
  const note = options?.thankYouNote ?? "Thank you for your business!";
  return `
    <div class="letterhead-footer">
      ${note ? `<div class="thank-you-note">${esc(note)}</div>` : ""}
      ${cfg.footerBarText ? `<div class="footer-bar" style="background-color: ${cfg.primaryColor}">
        ${esc(cfg.footerBarText)}
      </div>` : ""}
    </div>
  `;
}

/**
 * Wraps document content into a multi-page ready letterhead layout table.
 * Uses table-header-group and table-footer-group to automatically repeat
 * header and footer across printed pages.
 */
export function wrapInLetterhead(
  bodyContent: string,
  options?: LetterheadRenderOptions
): string {
  const cfg = resolveLetterhead(options);
  const headerHtml = renderLetterheadHeader(options);
  const footerHtml = renderLetterheadFooter(options);

  return `
  <div class="page-container">
    ${cfg.watermarkText ? `<div class="letterhead-watermark" style="color: ${cfg.primaryColor}">${esc(cfg.watermarkText)}</div>` : ""}

    <table class="document-layout-table">
      <thead class="document-header-group">
        <tr>
          <td class="layout-cell">
            ${headerHtml}
          </td>
        </tr>
      </thead>

      <tfoot class="document-footer-group">
        <tr>
          <td class="layout-cell">
            ${footerHtml}
          </td>
        </tr>
      </tfoot>

      <tbody>
        <tr>
          <td class="layout-cell">
            <div class="document-body">
              ${bodyContent}
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>`;
}

// ─── PDF Window Printing Launcher ─────────────────────────────────────────────

export function openPrintWindow(htmlContent: string, title = "Document") {
  // Documents open in a sandboxed window (no same-origin access), see lib/secure-open.ts.
  const features = "width=1040,height=900";

  // If htmlContent is already a full HTML document (e.g. Master AGENCY OS dual-side invoice), show it directly
  if (htmlContent.trim().startsWith("<!DOCTYPE html>") || htmlContent.trim().startsWith("<html")) {
    if (!openSandboxedHtml(htmlContent, title, { autoPrint: true, features })) {
      toast.error("Please allow popups for this site to download or print PDFs.");
    }
    return;
  }
  const doc = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <title>${esc(title)}</title>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        
        body {
          font-family: 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
          font-size: 12px;
          color: #1f2937;
          background: #f3f4f6;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }

        /* Suppress default browser printing headers and footers (URL, Date, Page Numbers) */
        @page {
          size: A4 portrait;
          margin: 0;
        }

        @media print {
          html, body {
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          .page-container {
            box-shadow: none !important;
            margin: 0 !important;
            max-width: 100% !important;
            width: 100% !important;
            border-radius: 0 !important;
            min-height: 100vh !important;
          }
          thead.document-header-group {
            display: table-header-group !important;
          }
          tfoot.document-footer-group {
            display: table-footer-group !important;
          }
          tr {
            page-break-inside: avoid !important;
          }
        }

        .page-container {
          max-width: 820px;
          margin: 20px auto;
          background: #ffffff;
          box-shadow: 0 10px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.05);
          position: relative;
          overflow: hidden;
          min-height: 1120px;
        }

        table.document-layout-table {
          width: 100%;
          border-collapse: collapse;
          border: none;
        }

        td.layout-cell {
          padding: 0;
          border: none;
        }

        /* Letterhead Header */
        .letterhead-header {
          padding: 24px 32px 14px 32px;
          background: #ffffff;
        }

        .header-content {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding-bottom: 14px;
          border-bottom: 2px solid #e0e7ff;
          box-shadow: 0 4px 6px -2px rgba(52, 81, 255, 0.12);
        }

        .brand-group {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .brand-title {
          font-size: 22px;
          font-weight: 900;
          color: #3451FF;
          letter-spacing: -0.5px;
          line-height: 1;
        }

        .brand-subtitle {
          font-size: 10px;
          font-weight: 600;
          color: #374151;
          margin-top: 3px;
          letter-spacing: 0.2px;
          text-transform: uppercase;
        }

        .contact-details {
          text-align: right;
          font-size: 10px;
          font-weight: 700;
          color: #111827;
          line-height: 1.45;
          letter-spacing: 0.2px;
        }

        /* Body Content Padding */
        .document-body {
          padding: 20px 32px 28px 32px;
        }

        /* Letterhead Footer */
        .letterhead-footer {
          width: 100%;
          background: #ffffff;
          padding: 12px 0 0 0;
        }

        .footer-bar {
          width: 100%;
          background: #3451FF;
          padding: 10px 16px;
          text-align: center;
          color: #ffffff;
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.8px;
          text-transform: uppercase;
        }

        .thank-you-note {
          text-align: center;
          font-size: 11px;
          color: #64748b;
          font-style: italic;
          margin-bottom: 10px;
        }

        /* Watermark - Prominent, crisp, subtle background branding */
        .letterhead-watermark {
          position: fixed;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%) rotate(-25deg);
          font-size: 78px;
          font-weight: 900;
          color: #3451FF;
          opacity: 0.08;
          letter-spacing: 12px;
          z-index: 0;
          pointer-events: none;
          white-space: nowrap;
          text-transform: uppercase;
          user-select: none;
        }

        /* Line Items Table Border Styling */
        .items-table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 22px;
          font-size: 11px;
          border: 1px solid #cbd5e1;
        }

        .items-table th {
          background-color: #3451FF;
          color: #ffffff;
          padding: 10px 8px;
          font-size: 10px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.4px;
          border: 1px solid #2840d8;
        }

        .items-table td {
          padding: 9px 8px;
          border: 1px solid #e2e8f0;
          vertical-align: middle;
        }

        .items-table tr:nth-child(even) {
          background-color: #f8fafc;
        }

        h1,h2,h3,h4 { font-weight: 700; }
        .text-right { text-align: right; }
        .text-center { text-align: center; }
        .text-muted { color: #6b7280; }
        .font-mono { font-family: 'Courier New', Courier, monospace; }
        .font-bold { font-weight: 700; }
      </style>
    </head>
    <body>
      ${htmlContent}
    </body>
    </html>
  `;
  if (!openSandboxedHtml(doc, title, { autoPrint: true, features })) {
    toast.error("Please allow popups for this site to download or print PDFs.");
  }
}

// ─── Invoice PDF HTML Generator ───────────────────────────────────────────────

export interface InvoiceData {
  id?: string | null;
  number?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  currency?: string | null;
  gstType?: string | null;
  status?: string | null;
  invoiceType?: string | null;

  clientName?: string | null;
  clientPhone?: string | null;
  clientGstin?: string | null;
  billingAddress?: string | null;
  clientCity?: string | null;
  clientPostalCode?: string | null;
  clientState?: string | null;
  placeOfSupply?: string | null;
  clientEmail?: string | null;
  clientPan?: string | null;

  lineItems?: Array<{
    description?: string;
    hsnSac?: string;
    qty?: number;
    unitPrice?: number;
    taxPercent?: number;
    amount?: number;
    discount?: number;
    discountType?: string;
  }> | null;
  /** Server totals. When the record has an id these are shown as stored. */
  subtotal?: number | null;
  taxAmount?: number | null;
  cgstAmount?: number | null;
  sgstAmount?: number | null;
  igstAmount?: number | null;
  discount?: number | null;
  discountType?: string | null;
  roundOff?: number | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  [key: string]: unknown;
}

/** Item rows per printed sheet. More lines print on further sheets: nothing is ever cut off. */
export const INVOICE_ROWS_PER_SHEET = 18;

/** The line items of an invoice as MoneyLine-compatible rows (never invents a line). */
export function invoiceLines(inv: { lineItems?: InvoiceData["lineItems"] }) {
  return Array.isArray(inv.lineItems) ? inv.lineItems : [];
}

/** IGST vs CGST+SGST for a saved or draft document, using the company state (decisions.md). */
export function invoiceIsInterState(inv: InvoiceData, company: CompanySettings): boolean {
  return resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    supplyState: inv.placeOfSupply || inv.clientState,
    supplyGstin: inv.clientGstin,
    gstType: inv.gstType,
  });
}

export function buildInvoiceHtml(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): string {
  const invNumber = inv.number || (inv as any).invoiceNumber || "—";
  const formattedDate = formatDocDate(inv.invoiceDate);
  const currency = inv.currency || "INR";
  const s = sym(currency);
  const clientName = inv.clientName || "—";
  const clientAddress = [
    inv.billingAddress || (inv as any).clientAddress,
    inv.clientCity,
    inv.clientState,
    inv.clientPostalCode,
  ].filter(Boolean).map(esc).join(", ") || "—";

  const placeOfSupply = inv.placeOfSupply || inv.clientState || "";
  const clientGstin = (inv.clientGstin || "").trim();
  const isProforma = inv.invoiceType === "PROFORMA";
  const bannerTitle = isProforma ? "PROFORMA INVOICE" : "TAX INVOICE";

  const rawLines = invoiceLines(inv);
  const interState = invoiceIsInterState(inv, company);
  const t = resolveDocTotals({ ...inv, lineItems: rawLines }, { interState });
  const words = amountToWords(t.total, currency);

  const companyName = company.legalName.trim();
  const companyAddr = [companyAddressLine(company), company.email.trim(), company.phone.trim()].filter(Boolean).map(esc).join(" | ");
  const companyGstin = company.gstin.trim();
  const logo = safeHttpUrl(company.logoUrl);
  const bank = {
    name: company.bankName.trim(),
    holder: company.bankAccountName.trim(),
    account: company.bankAccountNumber.trim(),
    ifsc: company.ifsc.trim(),
    upi: company.upiId.trim(),
  };
  const hasBank = !!(bank.name || bank.holder || bank.account || bank.ifsc || bank.upi);

  const rowHtml = (idx: number): string => {
    const item = rawLines[idx];
    const calc = t.lines[idx];
    if (!item || !calc) {
      return `
        <tr>
          <td style="text-align:center;color:transparent;">${idx + 1}</td>
          <td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td>
        </tr>`;
    }
    const discNote = calc.lineDiscount > 0
      ? `<div style="font-size:5pt;color:#64748b;">Discount: -${esc(s)}${fmt(calc.lineDiscount)}</div>`
      : "";
    const qtyNote = toNumber(item.qty, 1) !== 1
      ? `<div style="font-size:5pt;color:#64748b;">${esc(item.qty)} x ${esc(s)}${fmt(toNumber(item.unitPrice))}</div>`
      : "";
    return `
        <tr>
          <td style="text-align:center;font-weight:bold;">${idx + 1}</td>
          <td style="text-align:left;">${esc(item.description || "")}${qtyNote}${discNote}</td>
          <td style="text-align:center;">${esc(item.hsnSac || "")}</td>
          <td style="text-align:center;">${calc.taxPercent.toFixed(2)}</td>
          <td style="text-align:right;">${fmt(calc.lineSubtotal)}</td>
        </tr>`;
  };

  // Renders one half of a dual-side sheet (Original / Duplicate). `pageIdx` is the sheet number.
  function renderHalf(copyTitle: string, pageIdx: number, pageCount: number): string {
    const isLast = pageIdx === pageCount - 1;
    const start = pageIdx * INVOICE_ROWS_PER_SHEET;
    const rows = Array.from({ length: INVOICE_ROWS_PER_SHEET }, (_, i) => rowHtml(start + i)).join("");
    const pageLabel = pageCount > 1 ? ` (Sheet ${pageIdx + 1} of ${pageCount})` : "";
    return `
      <div class="invoice-half">
        <div class="half-tag">${copyTitle}${pageLabel}</div>
        ${INVOICE_HEADER_BANNER_BASE64 ? `<img src="${INVOICE_HEADER_BANNER_BASE64}" class="banner-img" alt="" />` : ""}

        <div class="co-header">
          ${logo ? `<img src="${esc(logo)}" class="co-logo" alt="" />` : ""}
          <div class="co-name">${companyName ? esc(companyName) : `<span class="warn">Company name not set: Settings &gt; Company</span>`}</div>
          ${companyAddr ? `<div class="co-addr">${companyAddr}</div>` : ""}
          <div class="co-gst">${companyGstin ? `GSTIN/UIN: ${esc(companyGstin)}` : `<span class="warn">${esc(COMPANY_GSTIN_WARNING)}</span>`}${company.pan.trim() ? ` &nbsp;|&nbsp; PAN: ${esc(company.pan.trim())}` : ""}</div>
        </div>

        <div class="tax-invoice-bar">${bannerTitle}</div>

        <table class="table-bordered meta-table">
          <tr>
            <td style="width: 50%;">Invoice No:- <strong>${esc(invNumber)}</strong></td>
            <td style="width: 50%;">Date: <strong>${esc(formattedDate)}</strong></td>
          </tr>
        </table>

        <table class="table-bordered parties-table">
          <tr>
            <td style="width: 50%;">
              <div class="party-title">Bill To,</div>
              <div class="party-name">${esc(clientName)}</div>
              <div class="party-text">${clientAddress}</div>
              <div class="party-text" style="margin-top:2px;">Place of Supply:- <strong>${esc(placeOfSupply || "—")}</strong></div>
              <div class="party-text">GSTIN/UIN: <strong>${clientGstin ? esc(clientGstin) : "Unregistered"}</strong></div>
            </td>
            <td style="width: 50%;">
              <div class="party-title">Ship To,</div>
              <div class="party-name">${esc(clientName)}</div>
              <div class="party-text">${clientAddress}</div>
            </td>
          </tr>
        </table>

        <table class="table-bordered items-table">
          <thead>
            <tr>
              <th style="width: 6%;">S.No</th>
              <th style="width: 48%;">Description</th>
              <th style="width: 14%;">HSN/SAC</th>
              <th style="width: 14%;">Tax Rate</th>
              <th style="width: 18%;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>

        ${isLast ? `
        <table class="table-bordered totals-section-table">
          <tr>
            <td style="width: 52%; vertical-align: top; padding: 3px;">
              <div style="font-weight: 800; font-size: 6.5pt; color: #1a1a54; margin-bottom: 2px;">Bank Details</div>
              ${hasBank ? `<div style="font-size: 5.6pt; line-height: 1.35; color: #1a1a54;">
                ${bank.holder ? `<div>Account Name: <strong>${esc(bank.holder)}</strong></div>` : ""}
                ${bank.name ? `<div>Bank Name: <strong>${esc(bank.name)}</strong></div>` : ""}
                ${bank.account ? `<div>Account No:- <strong>${esc(bank.account)}</strong></div>` : ""}
                ${bank.ifsc ? `<div>IFSC Code:- <strong>${esc(bank.ifsc)}</strong></div>` : ""}
                ${bank.upi ? `<div>UPI: <strong>${esc(bank.upi)}</strong></div>` : ""}
              </div>` : `<div class="warn" style="font-size: 5.6pt;">Bank details not set: Settings &gt; Company</div>`}
            </td>
            <td style="width: 48%; padding: 0; vertical-align: top;">
              <table class="totals-table">
                ${t.discount > 0 ? `<tr><td>Subtotal</td><td style="text-align:right;">${fmt(t.subtotal)}</td></tr>
                <tr><td>Discount</td><td style="text-align:right;">-${fmt(t.discount)}</td></tr>` : ""}
                <tr><td>Taxable</td><td style="text-align:right;">${fmt(t.taxable)}</td></tr>
                <tr><td>CGST</td><td style="text-align:right;">${fmt(t.cgst)}</td></tr>
                <tr><td>SGST</td><td style="text-align:right;">${fmt(t.sgst)}</td></tr>
                <tr><td>IGST</td><td style="text-align:right;">${fmt(t.igst)}</td></tr>
                <tr><td>Round Off.</td><td style="text-align:right;">${fmt(t.roundOff)}</td></tr>
                <tr class="gross-row"><td>Gross Amount</td><td style="text-align:right;">${esc(s)}${fmt(t.total)}</td></tr>
              </table>
            </td>
          </tr>
        </table>

        <div class="words-box">
          <strong>Amount in Words:-</strong> ${esc(words)}
        </div>` : `
        <div class="words-box" style="text-align:center;font-weight:700;">Continued on next sheet (${pageIdx + 1} of ${pageCount}): totals, bank details and amount in words are on the last sheet.</div>`}

        ${INVOICE_STAMP_BASE64 ? `<div class="stamp-box">
          <img src="${INVOICE_STAMP_BASE64}" class="stamp-img" alt="" />
        </div>` : `<div class="stamp-box"></div>`}

        <div class="footer-box">
          <div class="thankyou-text">Thank you for choosing us.</div>
          <div class="sig-container">
            <div class="sig-line"></div>
            <div class="sig-label">Authorized Signatory</div>
          </div>
        </div>

        <div class="decl-text">
          We declare that this invoice shows the actual price of the services described and that all particulars are true and correct.
        </div>
      </div>
    `;
  }

  const sheetCount = Math.max(1, Math.ceil(rawLines.length / INVOICE_ROWS_PER_SHEET));
  const sheets = Array.from({ length: sheetCount }, (_, pageIdx) => `
  <div class="sheet-wrapper">
    ${renderHalf("Original for Recipient", pageIdx, sheetCount)}
    ${renderHalf("Duplicate for Supplier", pageIdx, sheetCount)}
  </div>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Invoice-${esc(invNumber)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: #4a4a58;
      color: #0c0836;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    @page {
      size: A4 portrait;
      margin: 3mm;
    }
    @media print {
      body { background: #fff !important; }
      .no-print { display: none !important; }
      .sheet-wrapper {
        margin: 0 !important;
        box-shadow: none !important;
        padding: 0 !important;
      }
    }
    .no-print {
      position: sticky;
      top: 0;
      z-index: 9999;
      background: #1a1a54;
      color: #fff;
      padding: 10px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      box-shadow: 0 2px 10px rgba(0,0,0,0.3);
    }
    .print-btn {
      background: #3451ff;
      color: #fff;
      border: none;
      padding: 8px 18px;
      font-weight: 700;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }
    .close-btn {
      background: #475569;
      color: #fff;
      border: none;
      padding: 8px 14px;
      font-weight: 600;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }
    .sheet-wrapper {
      max-width: 210mm;
      min-height: 297mm;
      margin: 12px auto;
      background: #fff;
      padding: 2.5mm;
      box-shadow: 0 4px 20px rgba(0,0,0,0.25);
      display: flex;
      flex-direction: row;
      gap: 3mm;
      justify-content: space-between;
    }
    .invoice-half {
      width: 49.3%;
      border: 1.5px solid #1a1a54;
      display: flex;
      flex-direction: column;
      position: relative;
      background: #fff;
      box-sizing: border-box;
      padding: 1.5mm;
    }
    .half-tag {
      font-size: 6.8pt;
      font-style: italic;
      text-align: right;
      color: #1a1a54;
      font-weight: 600;
      margin-bottom: 1.5px;
    }
    .banner-img {
      width: 100%;
      height: auto;
      display: block;
      margin-bottom: 2px;
    }
    .co-header {
      text-align: center;
      margin-bottom: 2px;
    }
    .co-name {
      font-size: 11.5pt;
      font-weight: 900;
      color: #1a1a54;
      letter-spacing: 0.5px;
      line-height: 1.1;
    }
    .co-sub {
      font-size: 7.8pt;
      font-weight: 700;
      color: #432b85;
      font-style: italic;
      margin-top: 0.5px;
    }
    .co-addr {
      font-size: 5.1pt;
      color: #1a1a54;
      line-height: 1.25;
      margin-top: 1px;
      padding: 0 2px;
    }
    .co-gst {
      font-size: 6.8pt;
      font-weight: 800;
      color: #1a1a54;
      margin-top: 1px;
    }
    .tax-invoice-bar {
      background: #1a1a54;
      color: #fff;
      text-align: center;
      font-weight: 800;
      font-size: 7.8pt;
      padding: 2.5px 0;
      letter-spacing: 0.5px;
      margin-top: 2px;
    }
    .table-bordered {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }
    .table-bordered td, .table-bordered th {
      border: 1px solid #1a1a54;
      padding: 1.5px 3px;
      font-size: 5.9pt;
      vertical-align: top;
      color: #0c0836;
      word-break: break-word;
    }
    .meta-table {
      margin-top: 0px;
      background: #f7f7fd;
    }
    .meta-table td {
      font-size: 6.4pt;
      font-weight: 600;
      padding: 2px 4px;
    }
    .party-title {
      font-weight: 800;
      color: #1a1a54;
      font-size: 6.5pt;
      margin-bottom: 1px;
    }
    .party-name {
      font-weight: 800;
      color: #000;
      font-size: 6.8pt;
      margin-bottom: 1px;
    }
    .party-text {
      font-size: 5.6pt;
      color: #1a1a54;
      line-height: 1.25;
    }
    .items-table {
      margin-top: 0;
    }
    .items-table thead th {
      background: #1a1a54;
      color: #fff;
      font-weight: 700;
      font-size: 6.2pt;
      text-align: center;
      padding: 2px;
    }
    .items-table tbody td {
      height: 14.5px;
      padding: 1px 3px;
      font-size: 5.8pt;
    }
    .items-table tbody tr:nth-child(even) {
      background: #fafafc;
    }
    .totals-table {
      width: 100%;
      border-collapse: collapse;
    }
    .totals-table td {
      border: none;
      padding: 1px 3px;
      font-size: 5.8pt;
      color: #1a1a54;
    }
    .totals-table tr.gross-row td {
      background: #1a1a54;
      color: #fff;
      font-weight: 900;
      font-size: 6.8pt;
      padding: 2px 3px;
    }
    .words-box {
      border: 1px solid #1a1a54;
      border-top: none;
      padding: 2px 4px;
      font-size: 5.6pt;
      color: #1a1a54;
      background: #fbfbfd;
      min-height: 14px;
    }
    .stamp-box {
      text-align: center;
      margin-top: auto;
      padding-top: 10px;
      margin-bottom: 5px;
    }
    .stamp-img {
      height: 64px;
      width: 64px;
      object-fit: contain;
      display: inline-block;
    }
    .footer-box {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      padding: 3px 6px 1px 6px;
    }
    .thankyou-text {
      font-family: Georgia, serif;
      font-style: italic;
      font-size: 7.5pt;
      font-weight: bold;
      color: #1a1a54;
      padding-bottom: 2px;
    }
    .sig-container {
      text-align: center;
      width: 120px;
    }
    .sig-line {
      border-top: 1px solid #1a1a54;
      margin-bottom: 2px;
      width: 100%;
    }
    .sig-label {
      font-size: 6.2pt;
      font-weight: 800;
      color: #1a1a54;
    }
    .decl-text {
      font-size: 4.6pt;
      font-style: italic;
      color: #3b3a62;
      text-align: center;
      margin-top: 2px;
      line-height: 1.15;
    }
    .warn { color: #b91c1c; font-weight: 800; }
    .co-logo { max-height: 34px; max-width: 90px; object-fit: contain; display: block; margin: 0 auto 2px; }
    .sheet-wrapper + .sheet-wrapper { margin-top: 12px; }
    @media print {
      .sheet-wrapper {
        min-height: 0 !important;
        height: 289mm;
        break-after: page;
        page-break-after: always;
      }
      .sheet-wrapper:last-of-type { break-after: auto; page-break-after: auto; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <div style="font-size: 14px; font-weight: 700;">Invoice #${esc(invNumber)}${sheetCount > 1 ? ` (${rawLines.length} items on ${sheetCount} sheets)` : ""}</div>
  </div>
  ${sheets}
</body>
</html>`;
}


// ─── Quotation PDF HTML Generator ─────────────────────────────────────────────

export interface QuotationData {
  id?: string | null;
  number?: string | null;
  quotationDate?: string | null;
  validUntil?: string | null;
  currency?: string | null;
  status?: string | null;

  clientName?: string | null;
  clientPhone?: string | null;
  clientGstin?: string | null;
  clientAddress?: string | null;
  clientCity?: string | null;
  clientPostal?: string | null;
  clientState?: string | null;
  clientEmail?: string | null;
  clientPan?: string | null;

  lineItems?: Array<{
    itemName?: string; description?: string; hsnSac?: string;
    qty?: number; unitPrice?: number; taxPercent?: number;
    discount?: number; discountType?: string;
  }> | null;
  subtotal?: number | null;
  taxAmount?: number | null;
  cgstAmount?: number | null;
  sgstAmount?: number | null;
  igstAmount?: number | null;
  discount?: number | null;
  discountType?: string | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  signatureText?: string | null;
  [key: string]: unknown;
}

export function buildQuotationHtml(q: QuotationData, company: CompanySettings = EMPTY_COMPANY): string {
  const currency = q.currency || "INR";
  const s       = sym(currency);
  const lines   = Array.isArray(q.lineItems) ? q.lineItems : [];
  const interState = resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    supplyState: q.clientState,
    supplyGstin: q.clientGstin,
  });
  const t = resolveDocTotals({ ...q, lineItems: lines }, { interState });

  const lineRows = lines.map((item, i) => {
    const c = t.lines[i];
    const taxCols = interState
      ? `<td class="text-right" style="color:#2563eb;font-weight:600">${s}${fmt(c.igst)}</td>`
      : `<td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(c.cgst)}</td>
         <td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(c.sgst)}</td>`;
    const discNote = c.lineDiscount > 0
      ? `<div style="font-size:10px;color:#ef4444">Discount: -${s}${fmt(c.lineDiscount)}</div>`
      : "";
    return `
      <tr>
        <td style="color:#64748b;text-align:center">${i+1}</td>
        <td>
          <div style="font-weight:600;color:#0f172a">${esc(item.itemName ?? item.description) || ""}</div>
          ${item.description && item.itemName ? `<div style="font-size:10.5px;color:#64748b">${esc(item.description)}</div>` : ""}
          ${discNote}
        </td>
        <td style="color:#64748b;font-family:monospace">${esc(item.hsnSac) || "—"}</td>
        <td class="text-right">${esc(c.taxPercent)}%</td>
        <td class="text-right">${esc(item.qty ?? 1)}</td>
        <td class="text-right">${s}${fmt(toNumber(item.unitPrice))}</td>
        <td class="text-right">${s}${fmt(c.lineSubtotal)}</td>
        ${taxCols}
        <td class="text-right font-bold" style="color:#0f172a">${s}${fmt(c.total)}</td>
      </tr>`;
  }).join("");

  const taxHeader = interState
    ? `<th class="text-right">IGST</th>`
    : `<th class="text-right">CGST</th><th class="text-right">SGST</th>`;

  const taxSummary = interState
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#2563eb;font-weight:600"><span>IGST</span><span>${s}${fmt(t.igst)}</span></div>`
    : `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>CGST</span><span>${s}${fmt(t.cgst)}</span></div>
       <div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>SGST</span><span>${s}${fmt(t.sgst)}</span></div>`;

  const clAddrLine = [q.clientCity, q.clientState, q.clientPostal].filter(Boolean).map(esc).join(", ");

  const discountRow = t.discount > 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#ef4444"><span>Discount${String(q.discountType || "").toUpperCase().startsWith("PERC") && toNumber(q.discount) > 0 && !t.fromServer ? ` (${esc(toNumber(q.discount))}%)` : ""}</span><span>-${s}${fmt(t.discount)}</span></div>`
    : "";

  const bodyContent = `
    <!-- Header Meta -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
      <div></div>
      <div style="text-align:right">
        <div style="font-size:26px;font-weight:900;color:#0891b2;letter-spacing:1px;line-height:1">QUOTATION</div>
        <div style="font-size:14px;font-weight:700;font-family:monospace;color:#374151;margin-top:3px">${esc(q.number) || "—"}</div>
        <div style="margin-top:8px;font-size:11.5px;color:#64748b;line-height:1.45">
          <div><span style="font-weight:600;color:#334155">Date:</span> ${esc(formatDocDate(q.quotationDate))}</div>
          ${q.validUntil ? `<div><span style="font-weight:600;color:#334155">Valid Until:</span> ${esc(formatDocDate(q.validUntil))}</div>` : ""}
        </div>
      </div>
    </div>

    <!-- Client Box -->
    <div style="background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;padding:14px 18px;margin-bottom:22px">
      <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#0891b2;margin-bottom:6px">Quotation For</div>
      <div style="font-size:14px;font-weight:700;color:#0f172a">${esc(q.clientName) || "—"}</div>
      ${q.clientAddress ? `<div style="font-size:11.5px;color:#475569;margin-top:2px;line-height:1.4">${esc(q.clientAddress)}${clAddrLine ? ", "+clAddrLine : ""}</div>` : ""}
      ${q.clientPhone ? `<div style="font-size:11.5px;color:#475569">Ph: ${esc(q.clientPhone)}</div>` : ""}
      ${q.clientGstin ? `<div style="font-size:11px;font-family:monospace;color:#64748b;margin-top:2px">GSTIN: ${esc(q.clientGstin)}</div>` : ""}
    </div>

    <!-- Line Items Table (every line is printed; the table grows and the header repeats on each page) -->
    <table class="items-table">
      <thead>
        <tr style="background-color:#0891b2">
          <th style="width:28px;text-align:center">#</th>
          <th style="text-align:left">Item</th>
          <th style="text-align:left">HSN/SAC</th>
          <th class="text-right">GST%</th>
          <th class="text-right">Qty</th>
          <th class="text-right">Rate</th>
          <th class="text-right">Amount</th>
          ${taxHeader}
          <th class="text-right">Total</th>
        </tr>
      </thead>
      <tbody>${lineRows}</tbody>
    </table>

    <!-- Totals -->
    <div style="display:flex;justify-content:flex-end;margin-bottom:22px;page-break-inside:avoid">
      <div style="min-width:260px;font-size:12px">
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569"><span>Subtotal</span><span>${s}${fmt(t.subtotal)}</span></div>
        ${discountRow}
        ${t.discount > 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569"><span>Taxable value</span><span>${s}${fmt(t.taxable)}</span></div>` : ""}
        ${taxSummary}
        ${t.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#64748b"><span>Round Off</span><span>${s}${fmt(t.roundOff)}</span></div>` : ""}
        <div style="display:flex;justify-content:space-between;font-size:15px;font-weight:800;border-top:2px solid #0891b2;border-bottom:2px solid #0891b2;padding:7px 0;margin-top:6px;color:#0f172a">
          <span>Total (${esc(currency)})</span>
          <span class="font-mono">${s}${fmt(t.total)}</span>
        </div>
        ${t.total > 0 ? `<div style="font-size:10.5px;color:#64748b;font-style:italic;margin-top:6px;text-align:right">${esc(amountToWords(t.total, currency))}</div>` : ""}
      </div>
    </div>

    <!-- Notes & T&C -->
    ${q.notes || q.termsAndConditions ? `
    <div style="border-top:1px solid #e2e8f0;padding-top:14px;margin-top:18px;display:grid;grid-template-columns:1fr 1fr;gap:20px;font-size:11px">
      ${q.notes ? `<div><div style="font-weight:700;color:#334155;margin-bottom:4px">Notes</div><div style="color:#64748b;line-height:1.4">${esc(q.notes)}</div></div>` : ""}
      ${q.termsAndConditions ? `<div><div style="font-weight:700;color:#334155;margin-bottom:4px">Terms &amp; Conditions</div><div style="color:#64748b;line-height:1.4">${esc(q.termsAndConditions)}</div></div>` : ""}
    </div>` : ""}

    ${q.signatureText ? `<div style="margin-top:20px;text-align:right;font-size:11px"><div style="color:#64748b">Authorised by</div><div style="font-weight:700;font-size:14px;color:#0f172a;margin-top:4px">${esc(q.signatureText)}</div></div>` : ""}
  `;

  return wrapInLetterhead(bodyContent, {
    company,
    requireGstin: true,
    thankYouNote: `This quotation is valid until ${formatDocDate(q.validUntil)}. Prices are subject to change after this date.`,
  });
}


// ─── Proposal PDF HTML Generator ─────────────────────────────────────────────

export interface ProposalPdfData {
  title?: string | null;
  clientName?: string | null;
  template?: string | null;
  status?: string | null;
  validUntil?: string | null;
  notes?: string | null;
  createdAt?: string | null;
  value?: number | null;
  [key: string]: unknown;
}

const TEMPLATE_LABEL: Record<string, string> = {
  website:     "Website Design",
  social:      "Social Media Management",
  performance: "Performance Marketing",
  retainer:    "Monthly Retainer",
  branding:    "Brand Identity",
};

const STATUS_COLOR: Record<string, string> = {
  DRAFT:    "#6b7280",
  SENT:     "#2563eb",
  APPROVED: "#059669",
  REJECTED: "#dc2626",
};

export function buildProposalHtml(p: ProposalPdfData, company: CompanySettings = EMPTY_COMPANY): string {
  const statusColor = STATUS_COLOR[p.status ?? "DRAFT"] ?? "#6b7280";
  const templateLabel = esc(TEMPLATE_LABEL[p.template ?? ""] ?? p.template ?? "Proposal");

  const notesHtml = p.notes
    ? sanitizeRichHtml(p.notes)
        .replace(/<h1>/g, '<h1 style="font-size:20px;margin:16px 0 8px">')
        .replace(/<h2>/g, '<h2 style="font-size:16px;margin:14px 0 6px">')
        .replace(/<h3>/g, '<h3 style="font-size:14px;margin:12px 0 4px">')
        .replace(/<p>/g, '<p style="margin:6px 0;line-height:1.6;color:#374151">')
        .replace(/<ul>/g, '<ul style="margin:8px 0 8px 20px;color:#374151">')
        .replace(/<ol>/g, '<ol style="margin:8px 0 8px 20px;color:#374151">')
        .replace(/<li>/g, '<li style="margin:3px 0">')
        .replace(/<strong>/g, '<strong style="font-weight:700">')
        .replace(/<blockquote>/g, '<blockquote style="border-left:3px solid #e5e7eb;padding-left:12px;color:#6b7280;margin:10px 0">')
    : "<p style='color:#9ca3af;font-style:italic'>No content added yet.</p>";

  const bodyContent = `
    <!-- Header Hero Banner -->
    <div style="background:linear-gradient(135deg,#1e1b4b,#4338ca);color:#fff;border-radius:8px;padding:28px;margin-bottom:24px">
      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.1em;opacity:0.7;margin-bottom:8px">
        ${templateLabel}
      </div>
      <div style="font-size:24px;font-weight:800;line-height:1.2;margin-bottom:12px">${esc(p.title) || "Proposal"}</div>
      <div style="display:flex;gap:20px;font-size:12.5px;opacity:0.9;flex-wrap:wrap">
        ${p.clientName ? `<div><span style="opacity:0.75">Prepared for: </span><strong>${esc(p.clientName)}</strong></div>` : ""}
        ${p.validUntil ? `<div><span style="opacity:0.75">Valid until: </span><strong>${esc(p.validUntil)}</strong></div>` : ""}
        ${p.value ? `<div><span style="opacity:0.75">Value: </span><strong>${esc(formatINR(p.value))}</strong></div>` : ""}
        <div>
          <span style="background:${statusColor};color:#fff;padding:2px 10px;border-radius:20px;font-size:11px;font-weight:600">${esc(p.status) || "Draft"}</span>
        </div>
      </div>
    </div>

    <!-- Document Notes Content -->
    <div style="font-size:12.5px;line-height:1.7;color:#374151">
      ${notesHtml}
    </div>
  `;

  return wrapInLetterhead(bodyContent, {
    company,
    thankYouNote: p.createdAt ? `Created on ${formatDocDate(p.createdAt)}` : "",
  });
}

// ─── Purchase Order PDF HTML Generator ────────────────────────────────────────

export interface PurchaseOrderPdfData {
  id?: string | null;
  number?: string | null;
  orderDate?: string | null;
  deliveryDate?: string | null;
  currency?: string | null;
  gstType?: string | null;
  status?: string | null;

  vendorName?: string | null;
  contactPerson?: string | null;
  vendorPhone?: string | null;
  vendorGstin?: string | null;
  vendorAddress?: string | null;
  vendorCity?: string | null;
  vendorPostalCode?: string | null;
  vendorState?: string | null;
  vendorEmail?: string | null;
  vendorPan?: string | null;

  lineItems?: Array<{ description: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number; discount?: number; discountType?: string }> | null;
  subtotal?: number | null;
  taxAmount?: number | null;
  cgstAmount?: number | null;
  sgstAmount?: number | null;
  igstAmount?: number | null;
  discount?: number | null;
  discountType?: string | null;
  roundOff?: number | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  signatureUrl?: string | null;
}

export function buildPurchaseOrderHtml(po: PurchaseOrderPdfData, company: CompanySettings = EMPTY_COMPANY): string {
  const currency   = po.currency || "INR";
  const s          = sym(currency);
  const lines      = Array.isArray(po.lineItems) ? po.lineItems : [];
  // Place of supply for a purchase is the company's own state; the vendor's state decides CGST+SGST vs IGST.
  const isIGST     = resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    supplyState: po.vendorState,
    supplyGstin: po.vendorGstin,
    gstType: po.gstType,
  });
  const t = resolveDocTotals({ ...po, lineItems: lines }, { interState: isIGST });

  const lineRows = lines.map((item, i) => {
    const c = t.lines[i];
    const taxCols  = isIGST
      ? `<td class="text-right">${s}${fmt(c.igst)}</td>`
      : `<td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(c.cgst)}</td>
         <td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(c.sgst)}</td>`;
    return `
      <tr>
        <td style="color:#64748b;text-align:center">${i+1}</td>
        <td style="font-weight:600;color:#0f172a;word-break:break-word">${esc(item.description)}${c.lineDiscount > 0 ? `<div style="font-size:10px;color:#ef4444;font-weight:400">Discount: -${s}${fmt(c.lineDiscount)}</div>` : ""}</td>
        <td style="color:#64748b;font-family:monospace">${esc(item.hsnSac) || "—"}</td>
        <td class="text-right">${esc(c.taxPercent)}%</td>
        <td class="text-right">${esc(item.qty ?? 1)}</td>
        <td class="text-right">${s}${fmt(toNumber(item.unitPrice))}</td>
        <td class="text-right">${s}${fmt(c.lineSubtotal)}</td>
        ${taxCols}
        <td class="text-right font-bold" style="color:#0f172a">${s}${fmt(c.total)}</td>
      </tr>`;
  }).join("");

  const taxHeader = isIGST
    ? `<th class="text-right">IGST</th>`
    : `<th class="text-right">CGST</th>
       <th class="text-right">SGST</th>`;

  const taxSummary = isIGST
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569"><span style="color:#64748b">IGST</span><span class="font-mono">${s}${fmt(t.igst)}</span></div>`
    : `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>CGST</span><span class="font-mono">${s}${fmt(t.cgst)}</span></div>
       <div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>SGST</span><span class="font-mono">${s}${fmt(t.sgst)}</span></div>`;

  const discountRow = t.discount > 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#ef4444"><span>Discount</span><span class="font-mono">- ${s}${fmt(t.discount)}</span></div>`
    : "";

  const roundOffRow = t.roundOff !== 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#64748b"><span>Round Off</span><span class="font-mono">${t.roundOff > 0 ? "+" : ""}${s}${fmt(t.roundOff)}</span></div>`
    : "";

  const vendorAddrLine = [po.vendorCity, po.vendorState, po.vendorPostalCode].filter(Boolean).map(esc).join(", ");

  const sigUrl = safeHttpUrl(po.signatureUrl);
  const signatureSection = sigUrl
    ? `<div style="margin-top:16px;text-align:right">
        <img src="${esc(sigUrl)}" style="max-height:60px;max-width:160px;object-fit:contain" />
        <div style="font-size:10.5px;color:#64748b;margin-top:4px;font-weight:600">Authorised Signature</div>
      </div>`
    : "";

  const bodyContent = `
    <!-- Document Header Info -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
      <div></div>
      <div style="text-align:right">
        <div style="font-size:24px;font-weight:900;color:#3451FF;letter-spacing:1px;line-height:1">PURCHASE ORDER</div>
        <div style="font-size:14px;font-weight:700;font-family:monospace;color:#374151;margin-top:3px">${esc(po.number) || "—"}</div>
        <div style="margin-top:8px;font-size:11.5px;color:#64748b;line-height:1.45">
          <div><span style="font-weight:600;color:#334155">Order Date:</span> ${esc(formatDocDate(po.orderDate))}</div>
          ${po.deliveryDate ? `<div><span style="font-weight:600;color:#334155">Delivery Date:</span> ${esc(formatDocDate(po.deliveryDate))}</div>` : ""}
          ${po.status ? `<div><span style="font-weight:600;color:#334155">Status:</span> ${esc(po.status)}</div>` : ""}
        </div>
      </div>
    </div>

    <!-- Vendor Section Box -->
    <div style="background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;padding:14px 18px;margin-bottom:22px">
      <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#3451FF;margin-bottom:6px">Vendor</div>
      <div style="font-size:14px;font-weight:700;color:#0f172a">${esc(po.vendorName) || "—"}</div>
      ${po.contactPerson ? `<div style="font-size:11.5px;color:#475569;margin-top:2px"><span style="font-weight:600">Contact Person:</span> ${esc(po.contactPerson)}</div>` : ""}
      ${po.vendorAddress ? `<div style="font-size:11.5px;color:#475569;margin-top:2px;line-height:1.4">${esc(po.vendorAddress)}${vendorAddrLine ? ", "+vendorAddrLine : ""}</div>` : ""}
      ${po.vendorPhone ? `<div style="font-size:11.5px;color:#475569">Ph: ${esc(po.vendorPhone)}</div>` : ""}
      ${po.vendorEmail ? `<div style="font-size:11.5px;color:#475569">${esc(po.vendorEmail)}</div>` : ""}
      ${po.vendorGstin ? `<div style="font-size:11px;font-family:monospace;color:#64748b;margin-top:2px">Vendor GSTIN: ${esc(po.vendorGstin)}</div>` : ""}
      ${po.vendorPan ? `<div style="font-size:11px;font-family:monospace;color:#64748b">PAN: ${esc(po.vendorPan)}</div>` : ""}
    </div>

    <!-- Line Items Table (every line is printed; the table grows and the header repeats on each page) -->
    <table class="items-table">
      <thead>
        <tr>
          <th style="width:28px;text-align:center">#</th>
          <th style="text-align:left">Description</th>
          <th style="text-align:left">HSN/SAC</th>
          <th class="text-right">GST%</th>
          <th class="text-right">Qty</th>
          <th class="text-right">Unit Price</th>
          <th class="text-right">Amount</th>
          ${taxHeader}
          <th class="text-right">Total</th>
        </tr>
      </thead>
      <tbody>${lineRows}</tbody>
    </table>

    <!-- Totals Grid -->
    <div style="display:flex;justify-content:flex-end;margin-bottom:22px;page-break-inside:avoid">
      <div style="min-width:260px;font-size:12px">
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569">
          <span>Subtotal</span>
          <span class="font-mono">${s}${fmt(t.subtotal)}</span>
        </div>
        ${discountRow}
        ${taxSummary}
        ${roundOffRow}
        <div style="display:flex;justify-content:space-between;font-size:15px;font-weight:800;border-top:2px solid #3451FF;border-bottom:2px solid #3451FF;padding:7px 0;margin-top:6px;color:#0f172a">
          <span>Grand Total (${esc(currency)})</span>
          <span class="font-mono">${s}${fmt(t.total)}</span>
        </div>
        ${t.total > 0 ? `<div style="font-size:10.5px;color:#64748b;font-style:italic;margin-top:6px;text-align:right">${esc(amountToWords(t.total, currency))}</div>` : ""}
      </div>
    </div>

    ${signatureSection}

    <!-- Notes & Terms -->
    ${po.notes || po.termsAndConditions ? `
    <div style="border-top:1px solid #e2e8f0;padding-top:14px;margin-top:18px;display:grid;grid-template-columns:1fr 1fr;gap:20px;font-size:11px">
      ${po.notes ? `<div><div style="font-weight:700;color:#334155;margin-bottom:4px">Notes</div><div style="color:#64748b;line-height:1.4">${esc(po.notes)}</div></div>` : ""}
      ${po.termsAndConditions ? `<div><div style="font-weight:700;color:#334155;margin-bottom:4px">Terms &amp; Conditions</div><div style="color:#64748b;line-height:1.4">${esc(po.termsAndConditions)}</div></div>` : ""}
    </div>` : ""}
  `;

  return wrapInLetterhead(bodyContent, { company, requireGstin: true, thankYouNote: "Thank you for your business!" });
}

export interface WorkReportPdfData {
  id: string;
  title: string;
  period: string;
  startDate?: string;
  endDate?: string;
  status: string;
  employeeName?: string;
  employeeDesignation?: string;
  userEmail?: string;
  clientHandled?: string;
  managerName?: string;
  employeeId?: string;
  department?: string;
  role?: string;
  approvedByName?: string;
  managerRemarks?: string;
  projects?: Array<{
    projectName?: string;
    clientName?: string;
    taskDescription?: string;
    completionPercentage?: number;
    hoursSpent?: number;
    status?: string;
    managerComment?: string;
    remarks?: string;
  }>;
  selfAssessment?: string;
  summary?: string;
  managerFeedback?: string;
  currentVersion?: number;
  submittedAt?: string;
  reviewedAt?: string;
  approvedAt?: string;
  [key: string]: any;
}

export function buildWorkReportHtml(r: WorkReportPdfData, company: CompanySettings = EMPTY_COMPANY): string {
  const projects = Array.isArray(r.projects) ? r.projects : [];
  const empName = r.employeeName || "Employee";
  const empEmail = r.userEmail || "N/A";
  const managerName = r.managerName || "Reporting Manager";

  const totalHours = projects.reduce((acc, p) => acc + (Number(p.hoursSpent) || 0), 0);
  const completedProjects = projects.filter((p) => p.status === "Completed" || Number(p.completionPercentage) === 100);
  const pendingProjects = projects.filter((p) => p.status !== "Completed" && Number(p.completionPercentage) < 100);
  const completedCount = completedProjects.length;
  const pendingCount = pendingProjects.length;
  const completionRate = projects.length > 0 ? Math.round(projects.reduce((acc, p) => acc + (Number(p.completionPercentage) || 0), 0) / projects.length) : 0;

  const uniqueClients = Array.from(new Set(projects.map((p) => p.clientName).filter(Boolean)));
  const clientsListStr = uniqueClients.length > 0 ? uniqueClients.join(", ") : (r.clientHandled || "N/A");
  const clientCount = uniqueClients.length > 0 ? uniqueClients.length : (r.clientHandled && r.clientHandled !== "N/A" ? r.clientHandled.split(',').filter(Boolean).length : 0);

  const bodyContent = `
    <!-- Document Title & Header Meta -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
      <div>
        <div style="font-size:24px;font-weight:900;color:#3451FF;letter-spacing:1px;line-height:1">EMPLOYEE WORK REPORT</div>
        <div style="font-size:14px;font-weight:700;color:#0f172a;margin-top:4px">${esc(r.title)}</div>
        <div style="font-size:11.5px;color:#64748b;margin-top:3px">
          Reporting Period: <strong style="color:#334155">${esc(r.period)}</strong> (${esc(r.startDate || "N/A")} to ${esc(r.endDate || "N/A")})
        </div>
      </div>
      <div style="text-align:right">
        <span class="badge badge-${r.status.replace(/\s+/g, '')}">${esc(r.status)}</span>
        <div style="font-size:11px;font-family:monospace;color:#64748b;margin-top:6px">Report ID: #${esc(r.id.slice(0, 8).toUpperCase())}</div>
        <div style="font-size:11px;color:#64748b;margin-top:2px">Version v${r.currentVersion ?? 1}</div>
      </div>
    </div>

    <!-- 1. Employee Information -->
    <div class="section-box">
      <div class="section-box-title">Employee Information</div>
      <div class="grid-3" style="font-size:11.5px">
        <div>
          <span style="color:#64748b">Employee Name:</span>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(empName)}</div>
        </div>
        <div>
          <span style="color:#64748b">Employee ID / Email:</span>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.employeeId || empEmail)}</div>
        </div>
        <div>
          <span style="color:#64748b">Department / Role:</span>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.department || "Engineering")} / ${esc(r.employeeDesignation || r.role || "Team Member")}</div>
        </div>
        <div>
          <span style="color:#64748b">Reporting Manager:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${esc(managerName)}</div>
        </div>
        <div>
          <span style="color:#64748b">Reporting Period:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${esc(r.period)}</div>
        </div>
        <div>
          <span style="color:#64748b">Submission Date:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${r.submittedAt ? new Date(r.submittedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not Submitted'}</div>
        </div>
      </div>
    </div>

    <!-- 2. Client Summary -->
    <div class="section-box">
      <div class="section-box-title">Client Summary</div>
      <div class="grid-3" style="font-size:11.5px">
        <div>
          <span style="color:#64748b">Clients Handled This Month:</span>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.clientHandled || "N/A")}</div>
        </div>
        <div>
          <span style="color:#64748b">Client Names:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${esc(clientsListStr)}</div>
        </div>
        <div>
          <span style="color:#64748b">Number of Clients:</span>
          <div style="font-weight:700;color:#3451FF;margin-top:2px">${clientCount}</div>
        </div>
      </div>
    </div>

    <!-- 3. Projects & Deliverables -->
    <div class="section-header">Projects &amp; Deliverables</div>
    <table class="items-table">
      <thead>
        <tr>
          <th style="width:28px;text-align:center">#</th>
          <th style="text-align:left">Project</th>
          <th style="text-align:left">Client</th>
          <th style="text-align:left">Description / Deliverables</th>
          <th style="text-align:right">Hours</th>
          <th style="text-align:center">Completion %</th>
          <th style="text-align:center">Status</th>
          <th style="text-align:left">Remarks</th>
        </tr>
      </thead>
      <tbody>
        ${
          projects.length > 0
            ? projects.map((p, idx) => {
                const pStatus = p.status || "In Progress";
                const stBadgeClass = pStatus === "Completed" ? "badge-Approved" : (pStatus === "In Progress" ? "badge-Submitted" : "badge-Draft");
                return `
              <tr>
                <td style="color:#64748b;text-align:center">${idx + 1}</td>
                <td style="font-weight:700;color:#0f172a">${esc(p.projectName || "Unassigned")}</td>
                <td style="color:#475569">${esc(p.clientName || "—")}</td>
                <td style="color:#334155">${esc(p.taskDescription || "—")}</td>
                <td style="text-align:right;font-weight:600">${Number(p.hoursSpent || 0)} hrs</td>
                <td style="text-align:center;font-weight:700;color:#3451FF">${Number(p.completionPercentage || 0)}%</td>
                <td style="text-align:center"><span class="badge ${stBadgeClass}">${esc(pStatus)}</span></td>
                <td style="color:#64748b;font-size:10.5px">${esc(p.managerComment || p.remarks || "—")}</td>
              </tr>`;
              }).join("")
            : `<tr><td colspan="8" style="text-align:center;color:#64748b;font-style:italic">No projects or deliverables recorded.</td></tr>`
        }
      </tbody>
    </table>

    <!-- 4. Attendance Summary -->
    <div class="section-box">
      <div class="section-box-title">Attendance Summary</div>
      <div class="grid-3" style="font-size:11.5px">
        <div>
          <span style="color:#64748b">Active Reporting Window:</span>
          <div style="font-weight:600;color:#0f172a;margin-top:2px">${esc(r.startDate || "N/A")} to ${esc(r.endDate || "N/A")}</div>
        </div>
        <div>
          <span style="color:#64748b">Logged Work Hours:</span>
          <div style="font-weight:700;color:#3451FF;margin-top:2px">${totalHours} Hours</div>
        </div>
        <div>
          <span style="color:#64748b">Attendance Status:</span>
          <div style="font-weight:600;color:#059669;margin-top:2px">Present &amp; Active Logged</div>
        </div>
      </div>
    </div>

    <!-- 5. Performance Summary -->
    <div class="section-header">Performance Summary</div>
    <div class="grid-4" style="margin-bottom:20px">
      <div class="stat-card">
        <div class="stat-value">${projects.length}</div>
        <div class="stat-label">Total Projects</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:#059669">${completedCount}</div>
        <div class="stat-label">Projects Completed</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:#d97706">${pendingCount}</div>
        <div class="stat-label">Projects Pending</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${completionRate}%</div>
        <div class="stat-label">Completion Rate</div>
      </div>
    </div>

    <!-- 6. Self Assessment -->
    <div class="section-header">Self Assessment</div>
    <div class="text-content" style="margin-bottom:20px">
      ${esc(r.selfAssessment) || "<span style='color:#94a3b8;font-style:italic'>No self assessment notes provided for this period.</span>"}
    </div>

    <!-- 7. Manager Feedback (CONDITIONAL: Hidden if empty) -->
    ${
      r.managerFeedback && r.managerFeedback.trim() !== ""
        ? `
    <div class="section-header">Manager Feedback</div>
    <div class="text-content" style="background:#eff6ff;border-color:#bfdbfe;color:#1e3a8a;margin-bottom:20px">
      <div style="font-weight:700;color:#1d4ed8;margin-bottom:4px">Manager Remarks:</div>
      ${esc(r.managerFeedback)}
    </div>
    `
        : ""
    }

    <!-- 8. Approval Information -->
    <div class="section-box">
      <div class="section-box-title">Approval Information</div>
      <div class="grid-4" style="font-size:11px">
        <div>
          <span style="color:#64748b">Approved By:</span>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.approvedByName || (r.status === 'Approved' ? 'AGENCY OS Management' : 'N/A'))}</div>
        </div>
        <div>
          <span style="color:#64748b">Approval Date:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${r.approvedAt ? new Date(r.approvedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Pending Approval'}</div>
        </div>
        <div>
          <span style="color:#64748b">Report Status:</span>
          <div style="margin-top:2px"><span class="badge badge-${r.status.replace(/\s+/g, '')}">${esc(r.status)}</span></div>
        </div>
        <div>
          <span style="color:#64748b">Manager Remarks:</span>
          <div style="font-weight:600;color:#334155;margin-top:2px">${esc(r.managerRemarks || r.managerFeedback || "None")}</div>
        </div>
      </div>
    </div>

    <!-- 9. Signatures -->
    <div class="signature-grid">
      <div class="signature-box">
        <div class="signature-line">${esc(empName)}</div>
        <div style="font-weight:600;color:#334155;font-size:10.5px;margin-top:2px">Employee Signature</div>
        <div class="signature-sub">${esc(r.employeeDesignation || r.role || "Team Member")}</div>
        <div class="signature-sub">Date: ${r.submittedAt ? new Date(r.submittedAt).toLocaleDateString('en-IN') : '________________'}</div>
      </div>

      <div class="signature-box">
        <div class="signature-line">AGENCY OS Management</div>
        <div style="font-weight:600;color:#334155;font-size:10.5px;margin-top:2px">Manager Signature</div>
        <div class="signature-sub">Authorised Signatory</div>
        <div class="signature-sub">Date: ${r.approvedAt ? new Date(r.approvedAt).toLocaleDateString('en-IN') : 'Pending Approval'}</div>
      </div>
    </div>
  `;

  return wrapInLetterhead(bodyContent, { company, thankYouNote: "Official Employee Work Performance & Activity Report" });
}
