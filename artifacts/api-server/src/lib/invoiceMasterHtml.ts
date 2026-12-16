import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type { CompanySettings } from "./companySettings";
import { buildInvoiceRenderModel, COMPANY_GSTIN_WARNING } from "./invoiceRenderModel";

const currentDir = typeof __dirname !== "undefined" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

// Template images never change while the server runs: read each one once (a sync read on every PDF/HTML request
// blocks the event loop), including "not found".
const templateImageCache = new Map<string, string>();

function getTemplateImageBase64(imgName: string): string {
  const cached = templateImageCache.get(imgName);
  if (cached !== undefined) return cached;
  const value = readTemplateImageBase64(imgName);
  templateImageCache.set(imgName, value);
  return value;
}

function readTemplateImageBase64(imgName: string): string {
  const possiblePaths = [
    path.resolve(currentDir, "../../templates", imgName),
    path.resolve(currentDir, "../templates", imgName),
    path.resolve(process.cwd(), "artifacts/api-server/templates", imgName),
    path.resolve(process.cwd(), "artifacts/agency-os/public/images/invoice", imgName),
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return `data:image/png;base64,${fs.readFileSync(p).toString("base64")}`;
    }
  }
  return "";
}

function esc(str: unknown): string {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmt(n: unknown): string {
  const num = Number(n);
  if (isNaN(num)) return "0.00";
  return num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

function amountToWordsIndian(num: number): string {
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  function twoDigit(n: number) {
    if (n < 20) return ones[n];
    return (tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "")).trim();
  }
  function threeDigit(n: number) {
    if (n < 100) return twoDigit(n);
    return (ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " and " + twoDigit(n % 100) : "")).trim();
  }

  const rounded = Math.round(num * 100);
  const intPart = Math.floor(rounded / 100);
  const paise = rounded % 100;

  if (intPart === 0 && paise === 0) return "Zero Rupees Only.";

  let remaining = intPart;
  const crores = Math.floor(remaining / 10000000);
  remaining %= 10000000;
  const lakhs = Math.floor(remaining / 100000);
  remaining %= 100000;
  const thousands = Math.floor(remaining / 1000);
  remaining %= 1000;
  const hundreds = remaining;

  let result = "";
  if (crores > 0) result += (result ? " " : "") + twoDigit(crores) + " Crore";
  if (lakhs > 0) result += (result ? " " : "") + twoDigit(lakhs) + " Lakh";
  if (thousands > 0) result += (result ? " " : "") + twoDigit(thousands) + " Thousand";
  if (hundreds > 0) result += (result ? " " : "") + threeDigit(hundreds);

  result = (result.trim() || "Zero") + " Rupees";
  if (paise > 0) {
    result += " and " + twoDigit(paise) + " Paise";
  }
  return result + " Only.";
}

export function generateInvoiceMasterHtml(inv: any, company: CompanySettings): string {
  const bannerBase64 = getTemplateImageBase64("image1.png");
  let stampBase64 = getTemplateImageBase64("image3.png");
  if (!stampBase64) {
    stampBase64 = getTemplateImageBase64("image2.png");
  }

  // Everything below comes from the shared model: per-line tax, discount before tax, stored/recomputed totals,
  // issuer and bank details from the company settings only (no placeholders, no fallback client GSTIN).
  const model = buildInvoiceRenderModel(inv, company);
  const invNumber = model.number;
  const formattedDate = formatMasterDate(model.invoiceDate);
  const clientName = model.clientName || "";
  const clientAddress = esc(model.clientAddress);
  const placeOfSupply = model.placeOfSupply;
  const clientGstin = model.clientGstin || "Unregistered";
  const isIGST = model.gstType === "IGST";
  const isProforma = model.invoiceType === "PROFORMA";
  const bannerTitle = isProforma ? "PROFORMA INVOICE" : "TAX INVOICE";
  const t = model.totals;
  const co = model.company;
  const companyAddress = [co.address, co.city, co.state, co.pincode].filter(Boolean).map(esc).join(", ");
  const companyGstLine = co.gstin
    ? `GSTIN/UIN: ${esc(co.gstin)}`
    : `<span style="color:#b91c1c;font-weight:700;">${esc(COMPANY_GSTIN_WARNING)}</span>`;
  const currencySymbol = model.currency === "INR" ? "&#8377;" : esc(model.currency) + " ";
  const words = model.currency === "INR" ? amountToWordsIndian(model.grossRounded) : "";

  // One row per line item (the old 18-row cap hid lines that were still counted in the totals); at least 18 rows keep the layout.
  const TOTAL_SLOTS = Math.max(18, t.lines.length);
  const renderedRowsHtml = Array.from({ length: TOTAL_SLOTS }, (_, idx) => {
    const item = t.lines[idx];
    if (item) {
      return `
        <tr>
          <td style="text-align:center;font-weight:bold;">${idx + 1}</td>
          <td style="text-align:left;">${esc(item.description || "")}${item.lineDiscount > 0 ? `<div style="font-size:5.4pt;color:#555;">Discount: -${fmt(item.lineDiscount)}</div>` : ""}</td>
          <td style="text-align:center;">${esc(item.hsnSac || "")}</td>
          <td style="text-align:center;">${item.taxPercent.toFixed(2)}</td>
          <td style="text-align:right;">${fmt(item.amount)}</td>
        </tr>
      `;
    }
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

  function renderHalf(copyTitle: string) {
    return `
      <div class="invoice-half">
        <div class="half-tag">${copyTitle}</div>
        ${bannerBase64 ? `<img src="${bannerBase64}" class="banner-img" alt="Header" />` : ""}

        <div class="co-header">
          <div class="co-name">${esc(co.legalName)}</div>
          <div class="co-addr">${companyAddress}</div>
          <div class="co-gst">${companyGstLine}</div>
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
              <div class="party-text">${esc(inv.shippingAddress || model.clientAddress)}</div>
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
                ${co.bankName ? `<div>Bank Name: <strong>${esc(co.bankName)}</strong></div>` : ""}
                ${co.bankAccountName ? `<div>Account Name: <strong>${esc(co.bankAccountName)}</strong></div>` : ""}
                ${co.bankAccountNumber ? `<div>Account No:- <strong>${esc(co.bankAccountNumber)}</strong></div>` : ""}
                ${co.ifsc ? `<div>IFSC Code:- <strong>${esc(co.ifsc)}</strong></div>` : ""}
                ${co.upiId ? `<div>UPI: <strong>${esc(co.upiId)}</strong></div>` : ""}
                ${!co.bankName && !co.bankAccountNumber && !co.ifsc && !co.upiId ? `<div style="color:#b91c1c;">Bank details not set: Settings > Company</div>` : ""}
              </div>
            </td>
            <td style="width: 48%; padding: 0; vertical-align: top;">
              <table class="totals-table">
                <tr><td>Amount</td><td style="text-align:right;">${fmt(t.subtotal)}</td></tr>
                ${t.discountAmount > 0 ? `<tr><td>Discount</td><td style="text-align:right;">-${fmt(t.discountAmount)}</td></tr>` : ""}
                <tr><td>Taxable</td><td style="text-align:right;">${fmt(t.taxable)}</td></tr>
                <tr><td>CGST</td><td style="text-align:right;">${fmt(t.cgst)}</td></tr>
                <tr><td>SGST</td><td style="text-align:right;">${fmt(t.sgst)}</td></tr>
                <tr><td>IGST</td><td style="text-align:right;">${fmt(t.igst)}</td></tr>
                <tr><td>Round Off.</td><td style="text-align:right;">${model.roundOff !== 0 ? fmt(model.roundOff) : "0.00"}</td></tr>
                <tr class="gross-row"><td>Gross Amount</td><td style="text-align:right;">${currencySymbol}${fmt(model.grossRounded)}</td></tr>
              </table>
            </td>
          </tr>
        </table>

        <div class="words-box">
          <strong>Amount in Words:-</strong> ${esc(words)}
        </div>

        <div class="stamp-box">
          ${stampBase64 ? `<img src="${stampBase64}" class="stamp-img" alt="Certified Seal" />` : ""}
        </div>

        <div class="footer-box">
          <div class="thankyou-text">Thank you for choosing us.</div>
          <div class="sig-container">
            <div class="sig-line"></div>
            <div class="sig-label">Authorized Signatory</div>
          </div>
        </div>

        <div class="decl-text">
          We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct.
        </div>
      </div>
    `;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Invoice-${esc(invNumber)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: #fff;
      color: #0c0836;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    @page {
      size: A4 portrait;
      margin: 3mm;
    }
    .sheet-wrapper {
      max-width: 210mm;
      min-height: 297mm;
      margin: 0 auto;
      background: #fff;
      padding: 1.5mm;
      display: flex;
      flex-direction: row;
      gap: 3mm;
      justify-content: space-between;
      box-sizing: border-box;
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
  <div class="sheet-wrapper">
    ${renderHalf("Original for Recipient")}
    ${renderHalf("Duplicate for Supplier")}
  </div>
</body>
</html>`;
}
