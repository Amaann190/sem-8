import type { ClientData, InvoiceData } from "./client-dashboard-types";
import { printSummaryInvoice } from "@/lib/summary-invoice-print";
import type { CompanySettings } from "@/hooks/use-company-settings";

/** Prints the invoice summary. Issuer and bank details come from the company settings. */
export function printInvoice(inv: InvoiceData, client: ClientData, company: CompanySettings) {
  printSummaryInvoice({
    number: inv.number,
    status: inv.status,
    total: inv.total,
    subtotal: inv.subtotal,
    taxAmount: inv.gstAmount,
    dueDate: inv.dueDate,
    client: {
      companyName: client.companyName,
      email: client.email,
      billingAddress: client.billingAddress,
      gstin: client.gstin,
    },
  }, company);
}
