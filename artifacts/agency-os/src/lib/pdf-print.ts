/**
 * PDF Print Utility & Reusable Letterhead Service
 * Opens a styled A4 print window and triggers the browser's Save as PDF dialog.
 * Configured with official "AGENCY OS" letterhead, watermark, and print styling.
 */

import { esc, sanitizeRichHtml, sym, fmt, amountToWords } from "./pdf-utils";
export { esc, sanitizeRichHtml, sym, fmt, amountToWords };
import { INVOICE_HEADER_BANNER_BASE64, INVOICE_STAMP_BASE64 } from "../templates/invoice-images-base64";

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

export const DEFAULT_LETTERHEAD_CONFIG: LetterheadConfig = {
  brandName: "AGENCY OS",
  brandSubtitle: "Digital Marketing Agency",
  contactLine1: "123 Agency Street, Business District, City - 000000",
  contactLine2: "GSTIN/UIN: 00XXXXX0000X0Z0 | SUPPORT@AGENCYOS.LOCAL",
  contactLine3: "WWW.AGENCYOS.LOCAL",
  footerBarText: "AGENCY OS | GSTIN: 00XXXXX0000X0Z0 | Your Bank A/C: 00000000000000 | IFSC: BANK0000000",
  watermarkText: "AGENCY OS",
  primaryColor: "#3451FF",
  accentColor: "#e0e7ff",
};

// ─── Reusable Letterhead Renderers ────────────────────────────────────────────

export interface LetterheadRenderOptions {
  config?: Partial<LetterheadConfig>;
  thankYouNote?: string;
  customHeaderRight?: string;
}

const LOGO_SVG_DATA_URI = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><circle cx='256' cy='256' r='256' fill='%231D1037'/><g transform='translate(48, 168)'><path d='M 0 32 Q 0 20 12 20 L 48 20 Q 56 20 62 27 L 102 78 Q 108 85 102 92 L 62 143 Q 56 150 48 150 L 12 150 Q 0 150 0 138 Z' fill='%23FFFFFF'/><path d='M 68 32 Q 68 20 80 20 L 116 20 Q 124 20 130 27 L 170 78 Q 176 85 170 92 L 130 143 Q 124 150 116 150 L 80 150 Q 68 150 68 138 Z' fill='%23FFFFFF'/><text x='188' y='72' fill='%23FFFFFF' font-family='sans-serif' font-weight='800' font-size='70'>Blink</text><text x='188' y='140' fill='%23FFFFFF' font-family='sans-serif' font-weight='800' font-size='70'>Beyond</text><text x='328' y='172' fill='%23FFFFFF' font-family='sans-serif' font-weight='500' font-size='26'>media.</text></g></svg>";

/** Renders the top header block for the letterhead */
export function renderLetterheadHeader(options?: LetterheadRenderOptions): string {
  const cfg = { ...DEFAULT_LETTERHEAD_CONFIG, ...options?.config };
  return `
    <div class="letterhead-header">
      <div class="header-content">
        <div class="brand-group">
          <img src="${LOGO_SVG_DATA_URI}" alt="AGENCY OS" style="height: 44px; width: 44px; object-fit: contain; display: block;" />
          <div>
            <div class="brand-title" style="color: ${cfg.primaryColor}">${esc(cfg.brandName)}</div>
            <div class="brand-subtitle">${esc(cfg.brandSubtitle)}</div>
          </div>
        </div>
        ${
          options?.customHeaderRight
            ? `<div class="contact-details">${options.customHeaderRight}</div>`
            : `<div class="contact-details">
                <div>${esc(cfg.contactLine1)}</div>
                <div>${esc(cfg.contactLine2)}</div>
                <div>${esc(cfg.contactLine3)}</div>
              </div>`
        }
      </div>
    </div>
  `;
}

/** Renders the bottom footer block for the letterhead */
export function renderLetterheadFooter(options?: LetterheadRenderOptions): string {
  const cfg = { ...DEFAULT_LETTERHEAD_CONFIG, ...options?.config };
  const note = options?.thankYouNote ?? "Thank you for your business!";
  return `
    <div class="letterhead-footer">
      ${note ? `<div class="thank-you-note">${esc(note)}</div>` : ""}
      <div class="footer-bar" style="background-color: ${cfg.primaryColor}">
        ${esc(cfg.footerBarText)}
      </div>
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
  const cfg = { ...DEFAULT_LETTERHEAD_CONFIG, ...options?.config };
  const headerHtml = renderLetterheadHeader(options);
  const footerHtml = renderLetterheadFooter(options);

  return `
  <div class="page-container">
    <div class="letterhead-watermark" style="color: ${cfg.primaryColor}">${esc(cfg.watermarkText)}</div>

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
  const win = window.open("", "_blank", "width=1040,height=900");
  if (!win) {
    alert("Please allow popups for this site to download or print PDFs.");
    return;
  }

  // If htmlContent is already a full HTML document (e.g. Master AGENCY OS dual-side invoice), write directly
  if (htmlContent.trim().startsWith("<!DOCTYPE html>") || htmlContent.trim().startsWith("<html")) {
    win.document.open();
    win.document.write(htmlContent);
    win.document.close();
    win.focus();
    setTimeout(() => {
      try { win.print(); } catch {}
    }, 500);
    return;
  }
  win.document.write(`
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
      <script>
        window.onload = function() {
          setTimeout(function() {
            window.print();
          }, 250);
        };
      <\/script>
    </body>
    </html>
  `);
  win.document.close();
}

// ─── Invoice PDF HTML Generator ───────────────────────────────────────────────

export interface InvoiceData {
  number?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  currency?: string | null;
  gstType?: string | null;
  status?: string | null;

  logoUrl?: string | null;
  businessName?: string | null;
  businessPhone?: string | null;
  companyGstin?: string | null;
  businessAddress?: string | null;
  businessCity?: string | null;
  businessPostalCode?: string | null;
  businessState?: string | null;
  businessEmail?: string | null;
  businessPan?: string | null;

  clientName?: string | null;
  clientPhone?: string | null;
  clientGstin?: string | null;
  billingAddress?: string | null;
  clientCity?: string | null;
  clientPostalCode?: string | null;
  clientState?: string | null;
  clientEmail?: string | null;
  clientPan?: string | null;

  lineItems?: Array<{ description: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number }> | null;
  subtotal?: number | null;
  taxAmount?: number | null;
  discount?: number | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  signatureUrl?: string | null;
  bankDetails?: { bankName?: string; accountNumber?: string; ifsc?: string; accountName?: string } | null;
}

function formatMasterDate(dateStr?: string | null): string {
  if (!dateStr) return new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "2-digit" }).replace(/ /g, "-");
  const clean = String(dateStr).split("T")[0];
  const parts = clean.split("-").map(Number);
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const day = String(parts[2]).padStart(2, "0");
    const mon = months[(parts[1] || 1) - 1];
    const yr = String(parts[0]).slice(-2);
    return `${day}-${mon}-${yr}`;
  }
  return dateStr;
}

export function buildInvoiceHtml(inv: InvoiceData): string {
  const invNumber = inv.number || (inv as any).invoiceNumber || "0003";
  const formattedDate = formatMasterDate(inv.invoiceDate);
  const clientName = inv.clientName || "(name)";
  const clientAddress = [
    inv.billingAddress || (inv as any).clientAddress,
    inv.clientCity,
    inv.clientState,
    inv.clientPostalCode,
  ].filter(Boolean).map(esc).join(", ") || "[address]";

  const placeOfSupply = inv.clientState || (inv as any).placeOfSupply || "Maharashtra";
  const clientGstin = inv.clientGstin || "27AHQPB7460C1ZE";
  const isIGST =
    inv.gstType === "IGST" ||
    (!clientGstin.startsWith("27") &&
      !placeOfSupply.toLowerCase().includes("maharashtra") &&
      !placeOfSupply.toLowerCase().includes("mh"));

  const isProforma = (inv as any).invoiceType === "PROFORMA";
  const bannerTitle = isProforma ? "PROFORMA INVOICE" : "TAX INVOICE";

  const rawLines = inv.lineItems && inv.lineItems.length > 0
    ? inv.lineItems
    : [
        {
          description: "Digital Marketing & Social Media Management Services",
          hsnSac: "998361",
          taxPercent: 18,
          qty: 1,
          unitPrice: inv.subtotal || inv.total || 0,
        },
      ];

  const subtotal = rawLines.reduce((acc, it: any) => {
    const itemAmt = it.amount != null ? Number(it.amount) : (Number(it.qty || 1) * Number(it.unitPrice || 0));
    return acc + itemAmt;
  }, 0);

  const taxRate = rawLines[0]?.taxPercent || 18;
  const taxAmount = (subtotal * taxRate) / 100;
  const cgst = isIGST ? 0 : Number((taxAmount / 2).toFixed(2));
  const sgst = isIGST ? 0 : Number((taxAmount / 2).toFixed(2));
  const igst = isIGST ? Number(taxAmount.toFixed(2)) : 0;
  const grossAmount = Math.round(subtotal + taxAmount);
  const roundOff = Number((grossAmount - (subtotal + taxAmount)).toFixed(2));
  const words = amountToWords(grossAmount, "INR");

  // Generate 18 item rows exactly matching Excel rows 22-39
  const TOTAL_SLOTS = 18;
  const renderedRowsHtml = Array.from({ length: TOTAL_SLOTS }, (_, idx) => {
    const item: any = rawLines[idx];
    if (item) {
      const itemAmt = item.amount != null ? Number(item.amount) : (Number(item.qty || 1) * Number(item.unitPrice || 0));
      return `
        <tr>
          <td style="text-align:center;font-weight:bold;">${idx + 1}</td>
          <td style="text-align:left;">${esc(item.description || "")}</td>
          <td style="text-align:center;">${esc(item.hsnSac || "998361")}</td>
          <td style="text-align:center;">${(item.taxPercent || 18).toFixed(2)}</td>
          <td style="text-align:right;">${itemAmt.toFixed(2)}</td>
        </tr>
      `;
    }
    // Blank slot row
    return `
      <tr>
        <td style="text-align:center;color:transparent;">${idx + 1}</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
      </tr>
    `;
  }).join("");

  // Renders one half of the dual-side sheet
  function renderHalf(copyTitle: string) {
    return `
      <div class="invoice-half">
        <div class="half-tag">${copyTitle}</div>
        <img src="${INVOICE_HEADER_BANNER_BASE64}" class="banner-img" alt="AGENCY OS Header" />

        <div class="co-header">
          <div class="co-name">AGENCY OS</div>
          <div class="co-sub">Digital Marketing Agency</div>
          <div class="co-addr">123 Agency Street, Business District, City, City, State, 000000</div>
          <div class="co-gst">GSTIN/UIN: 00XXXXX0000X0Z0</div>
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
              <div class="party-text" style="margin-top:2px;">Place of Supply:- <strong>${esc(placeOfSupply)}</strong></div>
              <div class="party-text">GSTIN/UIN: <strong>${esc(clientGstin)}</strong></div>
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
            ${renderedRowsHtml}
          </tbody>
        </table>

        <table class="table-bordered totals-section-table">
          <tr>
            <td style="width: 52%; vertical-align: top; padding: 3px;">
              <div style="font-weight: 800; font-size: 6.5pt; color: #1a1a54; margin-bottom: 2px;">Bank Details</div>
              <div style="font-size: 5.6pt; line-height: 1.35; color: #1a1a54;">
                <div>Bank Name: <strong>Your Bank Name</strong></div>
                <div>Account No:- <strong>00000000000000</strong></div>
                <div>IFSC Code:- <strong>BANK0000000</strong></div>
              </div>
            </td>
            <td style="width: 48%; padding: 0; vertical-align: top;">
              <table class="totals-table">
                <tr><td>Taxable</td><td style="text-align:right;">${fmt(subtotal)}</td></tr>
                <tr><td>CGST</td><td style="text-align:right;">${fmt(cgst)}</td></tr>
                <tr><td>SGST</td><td style="text-align:right;">${fmt(sgst)}</td></tr>
                <tr><td>IGST</td><td style="text-align:right;">${fmt(igst)}</td></tr>
                <tr><td>Round Off.</td><td style="text-align:right;">${roundOff !== 0 ? fmt(roundOff) : "0.00"}</td></tr>
                <tr class="gross-row"><td>Gross Amount</td><td style="text-align:right;">₹${fmt(grossAmount)}</td></tr>
              </table>
            </td>
          </tr>
        </table>

        <div class="words-box">
          <strong>Amount in Words:-</strong> ${esc(words)}
        </div>

        <div class="stamp-box">
          <img src="${INVOICE_STAMP_BASE64}" class="stamp-img" alt="Certified Seal" />
        </div>

        <div class="footer-box">
          <div class="thankyou-text">Thank you for choosing us.</div>
          <div class="sig-container">
            <div class="sig-line"></div>
            <div class="sig-label">Authorized Signatory</div>
          </div>
        </div>

        <div class="decl-text">
          We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.
        </div>
      </div>
    `;
  }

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
  </style>
</head>
<body>
  <div class="no-print">
    <div style="font-size: 14px; font-weight: 700;">AGENCY OS Official Invoice #${esc(invNumber)}</div>
    <div style="display: flex; gap: 8px;">
      <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
      <button class="close-btn" onclick="window.close()">Close</button>
    </div>
  </div>

  <div class="sheet-wrapper">
    ${renderHalf("Original for Recipient")}
    ${renderHalf("Duplicate for Supplier")}
  </div>
</body>
</html>`;
}

// ─── Quotation PDF HTML Generator ─────────────────────────────────────────────

export interface QuotationData {
  number?: string | null;
  quotationDate?: string | null;
  validUntil?: string | null;
  currency?: string | null;
  status?: string | null;

  companyName?: string | null;
  companyPhone?: string | null;
  companyGstin?: string | null;
  companyAddress?: string | null;
  companyCity?: string | null;
  companyPostal?: string | null;
  companyState?: string | null;
  companyEmail?: string | null;
  companyPan?: string | null;

  clientName?: string | null;
  clientPhone?: string | null;
  clientGstin?: string | null;
  clientAddress?: string | null;
  clientCity?: string | null;
  clientPostal?: string | null;
  clientState?: string | null;
  clientEmail?: string | null;
  clientPan?: string | null;

  lineItems?: Array<{ itemName?: string; description?: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number }> | null;
  subtotal?: number | null;
  taxAmount?: number | null;
  discount?: number | null;
  discountType?: string | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  signatureText?: string | null;
  [key: string]: unknown;
}

export function buildQuotationHtml(q: QuotationData): string {
  const s       = sym(q.currency);
  const lines   = q.lineItems ?? [];
  const subtotal= q.subtotal ?? 0;
  const taxAmt  = q.taxAmount ?? 0;
  const discount= Number(q.discount ?? 0);
  const total   = q.total ?? 0;

  const lineRows = lines.map((item, i) => {
    const amount = (item.qty || 0) * (item.unitPrice || 0);
    const cgst   = amount * ((item.taxPercent || 0) / 2) / 100;
    const lineTotal = amount + cgst + cgst;
    return `
      <tr>
        <td style="color:#64748b;text-align:center">${i+1}</td>
        <td>
          <div style="font-weight:600;color:#0f172a">${esc(item.itemName ?? item.description) || ""}</div>
          ${item.description && item.itemName ? `<div style="font-size:10.5px;color:#64748b">${esc(item.description)}</div>` : ""}
        </td>
        <td style="color:#64748b;font-family:monospace">${esc(item.hsnSac) || "—"}</td>
        <td class="text-right">${esc(item.taxPercent)}%</td>
        <td class="text-right">${esc(item.qty)}</td>
        <td class="text-right">${s}${fmt(item.unitPrice)}</td>
        <td class="text-right">${s}${fmt(amount)}</td>
        <td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(cgst)}</td>
        <td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(cgst)}</td>
        <td class="text-right font-bold" style="color:#0f172a">${s}${fmt(lineTotal)}</td>
      </tr>`;
  }).join("");

  const clAddrLine = [q.clientCity, q.clientState, q.clientPostal].filter(Boolean).map(esc).join(", ");

  const discountRow = discount > 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#ef4444"><span>Discount</span><span>${s}${fmt(discount)}</span></div>`
    : "";

  const bodyContent = `
    <!-- Header Meta -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
      <div>
        ${q.companyGstin ? `<div style="font-size:11px;color:#64748b"><span style="font-weight:600">GSTIN:</span> <span style="font-family:monospace">${esc(q.companyGstin)}</span></div>` : ""}
      </div>
      <div style="text-align:right">
        <div style="font-size:26px;font-weight:900;color:#0891b2;letter-spacing:1px;line-height:1">QUOTATION</div>
        <div style="font-size:14px;font-weight:700;font-family:monospace;color:#374151;margin-top:3px">${esc(q.number) || "—"}</div>
        <div style="margin-top:8px;font-size:11.5px;color:#64748b;line-height:1.45">
          <div><span style="font-weight:600;color:#334155">Date:</span> ${esc(q.quotationDate) || "—"}</div>
          ${q.validUntil ? `<div><span style="font-weight:600;color:#334155">Valid Until:</span> ${esc(q.validUntil)}</div>` : ""}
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

    <!-- Line Items Table -->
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
          <th class="text-right">CGST</th>
          <th class="text-right">SGST</th>
          <th class="text-right">Total</th>
        </tr>
      </thead>
      <tbody>${lineRows}</tbody>
    </table>

    <!-- Totals -->
    <div style="display:flex;justify-content:flex-end;margin-bottom:22px">
      <div style="min-width:260px;font-size:12px">
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569"><span>Subtotal</span><span>${s}${fmt(subtotal)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>CGST</span><span>${s}${fmt(taxAmt/2)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>SGST</span><span>${s}${fmt(taxAmt/2)}</span></div>
        ${discountRow}
        <div style="display:flex;justify-content:space-between;font-size:15px;font-weight:800;border-top:2px solid #0891b2;border-bottom:2px solid #0891b2;padding:7px 0;margin-top:6px;color:#0f172a">
          <span>Total (${esc(q.currency) || "INR"})</span>
          <span class="font-mono">${s}${fmt(total)}</span>
        </div>
        ${total > 0 ? `<div style="font-size:10.5px;color:#64748b;font-style:italic;margin-top:6px;text-align:right">${esc(amountToWords(total, q.currency ?? "INR"))}</div>` : ""}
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
    thankYouNote: `This quotation is valid until ${esc(q.validUntil) || "—"}. Prices are subject to change after this date.`,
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

export function buildProposalHtml(p: ProposalPdfData): string {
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
        ${p.value ? `<div><span style="opacity:0.75">Value: </span><strong>₹${Number(p.value).toLocaleString("en-IN")}</strong></div>` : ""}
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
    thankYouNote: p.createdAt
      ? `Created on ${new Date(p.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}`
      : "Official AgencyOS Proposal",
  });
}

// ─── Purchase Order PDF HTML Generator ────────────────────────────────────────

export interface PurchaseOrderPdfData {
  number?: string | null;
  orderDate?: string | null;
  deliveryDate?: string | null;
  currency?: string | null;
  gstType?: string | null;
  status?: string | null;

  logoUrl?: string | null;
  businessName?: string | null;
  businessPhone?: string | null;
  companyGstin?: string | null;
  businessAddress?: string | null;
  businessCity?: string | null;
  businessPostalCode?: string | null;
  businessState?: string | null;
  businessEmail?: string | null;
  businessPan?: string | null;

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

  lineItems?: Array<{ description: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number }> | null;
  subtotal?: number | null;
  taxAmount?: number | null;
  discount?: number | null;
  roundOff?: number | null;
  total?: number | null;

  notes?: string | null;
  termsAndConditions?: string | null;
  signatureUrl?: string | null;
}

export function buildPurchaseOrderHtml(po: PurchaseOrderPdfData): string {
  const s          = sym(po.currency);
  const isIGST     = po.gstType === "IGST";
  const lines      = po.lineItems ?? [];
  const subtotal   = po.subtotal ?? 0;
  const taxAmount  = po.taxAmount ?? 0;
  const discount   = po.discount ?? 0;
  const roundOff   = po.roundOff ?? 0;
  const total      = po.total ?? 0;

  const lineRows = lines.map((item, i) => {
    const amount   = (item.qty || 0) * (item.unitPrice || 0);
    const taxAmt   = amount * ((item.taxPercent || 0) / 100);
    const half     = taxAmt / 2;
    const taxCols  = isIGST
      ? `<td class="text-right">${s}${fmt(taxAmt)}</td>`
      : `<td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(half)}</td>
         <td class="text-right" style="color:#059669;font-weight:600">${s}${fmt(half)}</td>`;
    return `
      <tr>
        <td style="color:#64748b;text-align:center">${i+1}</td>
        <td style="font-weight:600;color:#0f172a;word-break:break-word">${esc(item.description)}</td>
        <td style="color:#64748b;font-family:monospace">${esc(item.hsnSac) || "—"}</td>
        <td class="text-right">${esc(item.taxPercent)}%</td>
        <td class="text-right">${esc(item.qty)}</td>
        <td class="text-right">${s}${fmt(item.unitPrice)}</td>
        <td class="text-right">${s}${fmt(amount)}</td>
        ${taxCols}
        <td class="text-right font-bold" style="color:#0f172a">${s}${fmt(amount + taxAmt)}</td>
      </tr>`;
  }).join("");

  const taxHeader = isIGST
    ? `<th class="text-right">IGST</th>`
    : `<th class="text-right">CGST</th>
       <th class="text-right">SGST</th>`;

  const taxSummary = isIGST
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569"><span style="color:#64748b">IGST</span><span class="font-mono">${s}${fmt(taxAmount)}</span></div>`
    : `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>CGST</span><span class="font-mono">${s}${fmt(taxAmount/2)}</span></div>
       <div style="display:flex;justify-content:space-between;padding:3px 0;color:#059669;font-weight:600"><span>SGST</span><span class="font-mono">${s}${fmt(taxAmount/2)}</span></div>`;

  const discountRow = discount > 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#ef4444"><span>Discount</span><span class="font-mono">- ${s}${fmt(discount)}</span></div>`
    : "";

  const roundOffRow = roundOff !== 0
    ? `<div style="display:flex;justify-content:space-between;padding:3px 0;color:#64748b"><span>Round Off</span><span class="font-mono">${roundOff > 0 ? "+" : ""}${s}${fmt(roundOff)}</span></div>`
    : "";

  const vendorAddrLine = [po.vendorCity, po.vendorState, po.vendorPostalCode].filter(Boolean).map(esc).join(", ");

  const signatureSection = po.signatureUrl
    ? `<div style="margin-top:16px;text-align:right">
        <img src="${esc(po.signatureUrl)}" style="max-height:60px;max-width:160px;object-fit:contain" />
        <div style="font-size:10.5px;color:#64748b;margin-top:4px;font-weight:600">Authorised Signature</div>
      </div>`
    : "";

  const bodyContent = `
    <!-- Document Header Info -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
      <div>
        ${(po.companyGstin || po.businessPan) ? `
        <div style="font-size:11px;color:#64748b;line-height:1.5">
          ${po.companyGstin ? `<div><span style="font-weight:600">GSTIN:</span> <span style="font-family:monospace">${esc(po.companyGstin)}</span></div>` : ""}
          ${po.businessPan ? `<div><span style="font-weight:600">PAN:</span> <span style="font-family:monospace">${esc(po.businessPan)}</span></div>` : ""}
        </div>` : ""}
      </div>
      <div style="text-align:right">
        <div style="font-size:24px;font-weight:900;color:#3451FF;letter-spacing:1px;line-height:1">PURCHASE ORDER</div>
        <div style="font-size:14px;font-weight:700;font-family:monospace;color:#374151;margin-top:3px">${esc(po.number) || "—"}</div>
        <div style="margin-top:8px;font-size:11.5px;color:#64748b;line-height:1.45">
          <div><span style="font-weight:600;color:#334155">Order Date:</span> ${esc(po.orderDate) || "—"}</div>
          ${po.deliveryDate ? `<div><span style="font-weight:600;color:#334155">Delivery Date:</span> ${esc(po.deliveryDate)}</div>` : ""}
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
      ${po.companyGstin ? `<div style="font-size:11px;font-family:monospace;color:#64748b">Company GSTIN: ${esc(po.companyGstin)}</div>` : ""}
      ${po.vendorPan ? `<div style="font-size:11px;font-family:monospace;color:#64748b">PAN: ${esc(po.vendorPan)}</div>` : ""}
    </div>

    <!-- Line Items Table -->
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
    <div style="display:flex;justify-content:flex-end;margin-bottom:22px">
      <div style="min-width:260px;font-size:12px">
        <div style="display:flex;justify-content:space-between;padding:3px 0;color:#475569">
          <span>Subtotal</span>
          <span class="font-mono">${s}${fmt(subtotal)}</span>
        </div>
        ${taxSummary}
        ${discountRow}
        ${roundOffRow}
        <div style="display:flex;justify-content:space-between;font-size:15px;font-weight:800;border-top:2px solid #3451FF;border-bottom:2px solid #3451FF;padding:7px 0;margin-top:6px;color:#0f172a">
          <span>Grand Total (${esc(po.currency) || "INR"})</span>
          <span class="font-mono">${s}${fmt(total)}</span>
        </div>
        ${total > 0 ? `<div style="font-size:10.5px;color:#64748b;font-style:italic;margin-top:6px;text-align:right">${esc(amountToWords(total, po.currency ?? "INR"))}</div>` : ""}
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

  return wrapInLetterhead(bodyContent, { thankYouNote: "Thank you for your business!" });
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

export function buildWorkReportHtml(r: WorkReportPdfData): string {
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

  return wrapInLetterhead(bodyContent, { thankYouNote: "Official Employee Work Performance & Activity Report" });
}

export function getSavedBusinessDetails(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem("agencyos_biz_details") ?? "{}");
  } catch {
    return {};
  }
}

