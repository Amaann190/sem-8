import { openSandboxedHtml } from "@/lib/secure-open";
import { printSummaryInvoice } from "@/lib/summary-invoice-print";
import type { CompanySettings } from "@/hooks/use-company-settings";
export type PrintInvoiceData = {
  number: string;
  status: string;
  total: number;
  subtotal: number;
  gstRate: number;
  gstAmount: number;
  dueDate: Date | null;
  createdAt: Date;
  currency?: string;
  client: {
    companyName: string;
    email?: string | null;
    billingAddress?: string | null;
    gstin?: string | null;
  };
};

export function printAgreement(
  title: string,
  clientName: string,
  status: string,
  content: string
) {
  if (typeof window === "undefined") return;
  openSandboxedHtml(`
    <html>
      <head>
        <title>Agreement: ${title}</title>
        <style>
          body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; padding: 40px; color: #1e293b; line-height: 1.6; }
          .header { border-bottom: 2px solid #e2e8f0; padding-bottom: 20px; margin-bottom: 30px; }
          .title { font-size: 24px; font-weight: bold; margin: 0; color: #0f172a; }
          .meta { font-size: 14px; color: #64748b; margin-top: 5px; }
          .content { font-size: 16px; white-space: pre-wrap; margin-bottom: 40px; }
          .signature-section { margin-top: 50px; border-top: 1px dashed #cbd5e1; padding-top: 20px; }
          .signature-title { font-weight: bold; margin-bottom: 10px; }
        </style>
      </head>
      <body>
        <div class="header">
          <h1 class="title">${title}</h1>
          <div class="meta">Client: ${clientName} | Status: ${status}</div>
        </div>
        <div class="content">${content}</div>
        <div class="signature-section">
          <div class="signature-title">Acceptance and Signatures</div>
          <p>By signing below, both parties agree to the terms listed in this document.</p>
        </div>
      </body>
    </html>
  `, "Agreement", { autoPrint: true });
}

/** Prints the invoice summary. Issuer and bank details come from the company settings. */
export function printInvoice(inv: PrintInvoiceData, company: CompanySettings) {
  printSummaryInvoice({
    number: inv.number,
    status: inv.status,
    total: inv.total,
    subtotal: inv.subtotal,
    taxAmount: inv.gstAmount,
    issueDate: inv.createdAt,
    dueDate: inv.dueDate,
    currency: inv.currency,
    client: inv.client,
  }, company);
}
