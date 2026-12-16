/**
 * One-page invoice summary used by the client billing tab and the finance list.
 * These records carry totals only (no line items), so the page shows the stored taxable value,
 * tax and total as they are; it never invents a line item or a tax rate. Issuer, bank and GSTIN
 * come only from the company settings; an empty GSTIN prints the visible warning.
 */
import { esc, formatDocDate } from "./pdf-utils";
import { formatINR } from "./money";
import { openSandboxedHtml } from "./secure-open";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, companyAddressLine, type CompanySettings,
} from "../hooks/use-company-settings";

export interface SummaryInvoice {
  number: string;
  status: string;
  total: number;
  subtotal: number;
  taxAmount: number;
  issueDate?: Date | string | null;
  dueDate?: Date | string | null;
  currency?: string | null;
  client: { companyName: string; email?: string | null; billingAddress?: string | null; gstin?: string | null };
}

export function buildSummaryInvoiceHtml(inv: SummaryInvoice, company: CompanySettings = EMPTY_COMPANY): string {
  const money = (n: number) => esc(formatINR(n, { currency: inv.currency }));
  const gstin = company.gstin.trim();
  const bank: Array<[string, string]> = ([
    ["Account Name", company.bankAccountName],
    ["Bank Name", company.bankName],
    ["Account No", company.bankAccountNumber],
    ["IFSC Code", company.ifsc],
    ["UPI", company.upiId],
  ] as Array<[string, string]>).filter(([, v]) => v.trim());
  const paid = inv.status === "PAID";
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Invoice: ${esc(inv.number)}</title>
<style>
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; padding: 50px; color: #1e293b; line-height: 1.6; background: #fff; }
  .wrap { max-width: 800px; margin: 0 auto; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #6366f1; padding-bottom: 25px; margin-bottom: 35px; }
  .brand { font-size: 26px; font-weight: 800; color: #4f46e5; margin: 0; }
  .title { font-size: 32px; font-weight: 900; color: #0f172a; margin: 0; text-align: right; }
  .status { display: inline-block; padding: 4px 10px; font-size: 11px; font-weight: 700; border-radius: 9999px; text-transform: uppercase; margin-top: 8px; background: ${paid ? "#dcfce7" : "#fef3c7"}; color: ${paid ? "#15803d" : "#b45309"}; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-bottom: 40px; }
  h3 { font-size: 12px; font-weight: 700; text-transform: uppercase; color: #64748b; margin: 0 0 10px; }
  p { font-size: 14px; margin: 3px 0; color: #334155; }
  table { width: 100%; border-collapse: collapse; margin: 24px 0; }
  th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #64748b; padding: 12px 16px; border-bottom: 2px solid #e2e8f0; text-align: left; }
  td { padding: 12px 16px; font-size: 14px; border-bottom: 1px solid #e2e8f0; }
  .r { text-align: right; }
  .total td { font-size: 18px; font-weight: 800; border-top: 2px solid #e2e8f0; }
  .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; margin-top: 30px; }
  .warn { color: #b91c1c; font-weight: 800; }
  @media print { body { padding: 20px; } }
</style></head><body><div class="wrap">
  <div class="header">
    <div>
      ${company.logoUrl ? "" : ""}
      <h1 class="brand">${company.legalName.trim() ? esc(company.legalName) : `<span class="warn">Company name not set: Settings &gt; Company</span>`}</h1>
      ${companyAddressLine(company) ? `<p>${esc(companyAddressLine(company))}</p>` : ""}
      ${[company.email, company.phone, company.website].map((v) => v.trim()).filter(Boolean).length ? `<p>${esc([company.email, company.phone, company.website].map((v) => v.trim()).filter(Boolean).join(" | "))}</p>` : ""}
      <p>${gstin ? `GSTIN/UIN: <strong>${esc(gstin)}</strong>` : `<span class="warn">${esc(COMPANY_GSTIN_WARNING)}</span>`}${company.pan.trim() ? ` | PAN: ${esc(company.pan)}` : ""}</p>
    </div>
    <div><h2 class="title">INVOICE</h2><div class="r"><span class="status">${esc(inv.status)}</span></div></div>
  </div>
  <div class="grid">
    <div>
      <h3>Billed To</h3>
      <p style="font-weight:700;font-size:16px;color:#0f172a">${esc(inv.client.companyName)}</p>
      <p>Email: ${esc(inv.client.email || "—")}</p>
      <p>Address: ${esc(inv.client.billingAddress || "—")}</p>
      <p>GSTIN: <strong>${inv.client.gstin ? esc(inv.client.gstin) : "Unregistered"}</strong></p>
    </div>
    <div>
      <h3>Invoice Details</h3>
      <p>Invoice No: <strong>${esc(inv.number)}</strong></p>
      <p>Date: ${esc(formatDocDate(inv.issueDate))}</p>
      <p>Due Date: ${esc(formatDocDate(inv.dueDate))}</p>
      <p>Currency: ${esc(inv.currency || "INR")}</p>
    </div>
  </div>
  <table>
    <thead><tr><th>Summary</th><th class="r" style="width:180px">Amount</th></tr></thead>
    <tbody>
      <tr><td>Taxable value</td><td class="r">${money(inv.subtotal)}</td></tr>
      <tr><td>Tax (GST)</td><td class="r">${money(inv.taxAmount)}</td></tr>
      <tr class="total"><td>Grand Total</td><td class="r">${money(inv.total)}</td></tr>
    </tbody>
  </table>
  <div class="box">
    <h3>Payment Details</h3>
    ${bank.length
      ? bank.map(([k, v]) => `<p><span style="color:#64748b">${esc(k)}:</span> ${esc(v)}</p>`).join("")
      : `<p class="warn">Bank details not set: Settings &gt; Company</p>`}
  </div>
</div></body></html>`;
}

export function printSummaryInvoice(inv: SummaryInvoice, company: CompanySettings = EMPTY_COMPANY): void {
  if (typeof window === "undefined") return;
  openSandboxedHtml(buildSummaryInvoiceHtml(inv, company), "Invoice", { autoPrint: true });
}
