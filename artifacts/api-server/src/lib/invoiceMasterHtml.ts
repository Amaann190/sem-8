import type { CompanySettings } from "./companySettings";
import { buildInvoiceRenderModel, COMPANY_GSTIN_WARNING } from "./invoiceRenderModel";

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

  // One row per line item: a long table flows onto further pages and the browser repeats its header row.
  const rows = t.lines.map((item, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td>${esc(item.description || "")}${item.lineDiscount > 0 ? `<div class="muted">Discount: -${fmt(item.lineDiscount)}</div>` : ""}</td>
            <td>${esc(item.hsnSac || "")}</td>
            <td class="num">${item.taxPercent.toFixed(2)}</td>
            <td class="num">${fmt(item.amount)}</td>
          </tr>`).join("");
  const totalRow = (label: string, value: string) => `<tr><td>${label}</td><td class="num">${value}</td></tr>`;
  const bankLines = [
    co.bankAccountName && `<div>Account name: ${esc(co.bankAccountName)}</div>`,
    co.bankName && `<div>Bank: ${esc(co.bankName)}</div>`,
    co.bankAccountNumber && `<div>Account no: ${esc(co.bankAccountNumber)}</div>`,
    co.ifsc && `<div>IFSC: ${esc(co.ifsc)}</div>`,
    co.upiId && `<div>UPI: ${esc(co.upiId)}</div>`,
  ].filter(Boolean).join("");

  function renderCopy(copyTitle: string) {
    return `
  <section class="invoice-page">
    <header class="inv-head">
      <div class="inv-issuer">
        <div class="inv-company">${esc(co.legalName)}</div>
        <div class="muted">${companyAddress}</div>
        <div>${companyGstLine}</div>
      </div>
      <div class="inv-doc">
        <div class="inv-title">${bannerTitle}</div>
        <div class="inv-copy">${copyTitle}</div>
        <div class="inv-meta">Invoice no: <strong>${esc(invNumber)}</strong><br />Date: <strong>${esc(formattedDate)}</strong></div>
      </div>
    </header>

    <div class="inv-parties">
      <div>
        <div class="inv-label">Bill to</div>
        <div class="inv-name">${esc(clientName)}</div>
        <div>${clientAddress}</div>
        <div>GSTIN/UIN: ${esc(clientGstin)}</div>
      </div>
      <div>
        <div class="inv-label">Ship to</div>
        <div class="inv-name">${esc(clientName)}</div>
        <div>${esc(inv.shippingAddress || model.clientAddress)}</div>
        <div>Place of supply: ${esc(placeOfSupply)}</div>
      </div>
    </div>

    <table class="inv-items">
      <thead>
        <tr><th style="width:7%">#</th><th>Description</th><th style="width:15%">HSN/SAC</th><th class="num" style="width:12%">Tax %</th><th class="num" style="width:20%">Amount</th></tr>
      </thead>
      <tbody>${rows}
      </tbody>
    </table>

    <div class="inv-summary">
      <div class="inv-bank">
        <div class="inv-label">Bank details</div>
        ${bankLines || `<div class="warn">Bank details not set: Settings &gt; Company</div>`}
      </div>
      <table class="inv-totals">
        ${t.discountAmount > 0 ? totalRow("Subtotal", fmt(t.subtotal)) + totalRow("Discount", `-${fmt(t.discountAmount)}`) : ""}
        ${totalRow("Taxable value", fmt(t.taxable))}
        ${isIGST ? totalRow("IGST", fmt(t.igst)) : totalRow("CGST", fmt(t.cgst)) + totalRow("SGST", fmt(t.sgst))}
        ${model.roundOff !== 0 ? totalRow("Round off", fmt(model.roundOff)) : ""}
        <tr class="grand"><td>Total</td><td class="num">${currencySymbol}${fmt(model.grossRounded)}</td></tr>
      </table>
    </div>

    ${words ? `<div class="inv-words">Amount in words: <strong>${esc(words)}</strong></div>` : ""}

    <footer class="inv-foot">
      <div class="muted">We declare that this invoice shows the actual price of the goods or services described and that all particulars are true and correct.</div>
      <div class="inv-sign">Authorised signatory</div>
    </footer>
  </section>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Invoice-${esc(invNumber)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body {
      font-family: system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 9.5pt;
      line-height: 1.4;
      color: #1f2937;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    @page { size: A4 portrait; margin: 12mm; }
    .invoice-page { max-width: 186mm; margin: 0 auto; break-after: page; page-break-after: always; }
    .invoice-page:last-of-type { break-after: auto; page-break-after: auto; }
    .inv-head { display: flex; justify-content: space-between; gap: 10mm; padding-bottom: 5mm; border-bottom: 2px solid #6D28D9; }
    .inv-issuer { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .inv-logo { display: block; max-height: 14mm; max-width: 45mm; object-fit: contain; margin-bottom: 2mm; }
    .inv-company { font-size: 14pt; font-weight: 700; line-height: 1.2; color: #111827; }
    .inv-doc { text-align: right; }
    .inv-title { font-size: 15pt; font-weight: 700; line-height: 1.2; color: #6D28D9; white-space: nowrap; }
    .inv-copy, .muted { font-size: 8.5pt; color: #4b5563; }
    .inv-meta { margin-top: 2mm; }
    .inv-parties { display: flex; gap: 10mm; padding: 5mm 0; }
    .inv-parties > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .inv-label { font-size: 8.5pt; font-weight: 600; color: #6D28D9; margin-bottom: 1mm; }
    .inv-name { font-weight: 700; color: #111827; }
    table { width: 100%; border-collapse: collapse; }
    .inv-items th { font-size: 8.5pt; font-weight: 600; text-align: left; color: #374151; background: #f3f4f6; padding: 2mm; }
    .inv-items td { padding: 2mm; border-bottom: 1px solid #e5e7eb; vertical-align: top; overflow-wrap: anywhere; }
    .inv-items tr { break-inside: avoid; page-break-inside: avoid; }
    .inv-items .num, .inv-totals .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .inv-summary { display: flex; justify-content: space-between; gap: 10mm; padding-top: 5mm; break-inside: avoid; page-break-inside: avoid; }
    .inv-bank { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .inv-totals { width: 72mm; }
    .inv-totals td { padding: 1mm 0; }
    .inv-totals .grand td { padding-top: 2mm; border-top: 2px solid #6D28D9; font-size: 11.5pt; font-weight: 700; color: #111827; }
    .inv-words { margin-top: 4mm; padding: 2.5mm 3mm; background: #f5f3ff; break-inside: avoid; page-break-inside: avoid; }
    .inv-foot { display: flex; justify-content: space-between; align-items: flex-end; gap: 10mm; margin-top: 16mm; break-inside: avoid; page-break-inside: avoid; }
    .inv-foot .muted { max-width: 100mm; }
    .inv-sign { width: 55mm; padding-top: 1.5mm; border-top: 1px solid #6b7280; text-align: center; }
    .warn { color: #b91c1c; font-weight: 700; }
    @media screen {
      body { background: #e5e7eb; padding: 16px; }
      .invoice-page { max-width: 210mm; padding: 12mm; background: #fff; }
      .invoice-page + .invoice-page { margin-top: 16px; }
    }
  </style>
</head>
<body>
  ${renderCopy("Original for recipient")}
  ${renderCopy("Duplicate for supplier")}
</body>
</html>`;
}
