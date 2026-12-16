import ExcelJS from "exceljs";
import type { CompanySettings } from "./companySettings";
import { buildInvoiceRenderModel } from "./invoiceRenderModel";

/**
 * Server-side Excel export of one invoice (POST /invoices/export-excel, GET /invoices/:id/excel).
 *
 * Built with exceljs, so there is no template file and no line cap (the old template-patching code held 18 lines and
 * needed an INVOICE_FORMAT.xlsx that was never part of the repository). Every line prints, tax and discount follow the
 * shared totals rule (lib/money.ts via invoiceRenderModel), and the issuer and bank details come from the company
 * settings only. Cell values are written as values (never as formulas), so user text cannot become a formula.
 */

const MONEY_FMT = '#,##0.00;[Red]-#,##0.00';
const RATE_FMT = '0.##"%"';
const BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin" },
  left: { style: "thin" },
  bottom: { style: "thin" },
  right: { style: "thin" },
};

function amountToWordsIndian(num: number): string {
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const twoDigit = (n: number) => (n < 20 ? ones[n] : (tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "")).trim());
  const threeDigit = (n: number) =>
    n < 100 ? twoDigit(n) : (ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + twoDigit(n % 100) : "")).trim();
  const toWords = (n: number) => {
    if (n === 0) return "Zero";
    const crore = Math.floor(n / 10000000);
    const lakh = Math.floor((n % 10000000) / 100000);
    const thou = Math.floor((n % 100000) / 1000);
    const rem = n % 1000;
    const res: string[] = [];
    if (crore) res.push(twoDigit(crore) + " Crore");
    if (lakh) res.push(twoDigit(lakh) + " Lakh");
    if (thou) res.push(twoDigit(thou) + " Thousand");
    if (rem) res.push(threeDigit(rem));
    return res.join(" ").trim();
  };
  const rupees = Math.floor(num);
  const paise = Math.round((num - rupees) * 100);
  let res = toWords(rupees) + " Rupees";
  if (paise > 0) res += " And " + toWords(paise) + " Paise";
  return res + " Only.";
}

/** Characters that are illegal in XML 1.0 would corrupt the workbook. */
function clean(value: unknown): string {
  if (value == null) return "";
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

export async function generateInvoiceMasterExcel(inv: any, company: CompanySettings): Promise<Buffer> {
  const model = buildInvoiceRenderModel(inv, company);
  const items = model.totals.lines;
  const isIGST = model.gstType === "IGST";
  const isProforma = model.invoiceType === "PROFORMA";

  const wb = new ExcelJS.Workbook();
  wb.creator = clean(company.legalName) || "Agency OS";
  wb.created = new Date();
  const ws = wb.addWorksheet("Invoice", {
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = [
    { key: "sno", width: 6 },
    { key: "desc", width: 46 },
    { key: "hsn", width: 12 },
    { key: "qty", width: 9 },
    { key: "rate", width: 13 },
    { key: "disc", width: 12 },
    { key: "taxable", width: 14 },
    { key: "tax", width: 8 },
    { key: "amount", width: 15 },
  ];
  const lastCol = 9;
  const mergedRow = (text: string, opts: { bold?: boolean; size?: number; align?: "left" | "center" | "right"; wrap?: boolean } = {}) => {
    const row = ws.addRow([clean(text)]);
    ws.mergeCells(row.number, 1, row.number, lastCol);
    const cell = row.getCell(1);
    cell.font = { bold: Boolean(opts.bold), size: opts.size ?? 11 };
    cell.alignment = { horizontal: opts.align ?? "left", vertical: "middle", wrapText: opts.wrap ?? true };
    return row;
  };

  mergedRow(clean(company.legalName) || "Company name not set (Settings > Company)", { bold: true, size: 14, align: "center" });
  const addressLine = [company.address, company.city, company.state, company.pincode].filter(Boolean).join(", ");
  if (addressLine) mergedRow(addressLine, { align: "center" });
  mergedRow(
    company.gstin ? `GSTIN: ${company.gstin}${company.pan ? `   PAN: ${company.pan}` : ""}` : "Company GSTIN not set: Settings > Company",
    { align: "center", bold: !company.gstin },
  );
  const contact = [company.email, company.phone, company.website].filter(Boolean).join("   ");
  if (contact) mergedRow(contact, { align: "center" });
  ws.addRow([]);
  mergedRow(isProforma ? "PROFORMA INVOICE" : "TAX INVOICE", { bold: true, size: 13, align: "center" });
  mergedRow(`Invoice No: ${model.number || "Draft"}`, { bold: true });
  mergedRow(`Date: ${model.invoiceDate ?? ""}`);
  ws.addRow([]);
  mergedRow("Bill To", { bold: true });
  mergedRow(model.clientName || "", { bold: true });
  if (model.clientAddress) mergedRow(model.clientAddress);
  mergedRow(`Place of Supply: ${model.placeOfSupply}`);
  mergedRow(`GSTIN/UIN: ${model.clientGstin || "Unregistered"}`);
  ws.addRow([]);

  const head = ws.addRow(["#", "Description", "HSN/SAC", "Qty", "Rate", "Discount", "Taxable value", "Tax %", "Amount"]);
  head.font = { bold: true };
  head.eachCell((c) => {
    c.border = BORDER;
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFEFEF" } };
    c.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });

  items.forEach((it, idx) => {
    const r = ws.addRow([
      idx + 1,
      clean(it.itemName ? `${it.itemName}${it.description ? " - " + it.description : ""}` : it.description),
      clean(it.hsnSac ?? ""),
      it.qty,
      it.unitPrice,
      it.lineDiscount + it.invoiceDiscountShare,
      it.taxable,
      it.taxPercent,
      it.amount,
    ]);
    r.eachCell((c) => {
      c.border = BORDER;
      c.alignment = { vertical: "top", wrapText: true };
    });
    r.getCell(3).numFmt = "@";
    r.getCell(4).numFmt = "#,##0.###";
    for (const col of [5, 6, 7, 9]) r.getCell(col).numFmt = MONEY_FMT;
    r.getCell(8).numFmt = RATE_FMT;
  });

  ws.addRow([]);
  const totalRow = (label: string, value: number, bold = false) => {
    const r = ws.addRow([]);
    ws.mergeCells(r.number, 1, r.number, 8);
    r.getCell(1).value = label;
    r.getCell(1).alignment = { horizontal: "right" };
    r.getCell(9).value = value;
    r.getCell(9).numFmt = MONEY_FMT;
    r.font = { bold };
    r.getCell(9).border = BORDER;
  };
  totalRow("Subtotal", model.totals.subtotal);
  if (model.totals.discountAmount) totalRow("Discount", -model.totals.discountAmount);
  totalRow("Taxable value", model.totals.taxable);
  if (isIGST) {
    totalRow("IGST", model.totals.igst);
  } else {
    totalRow("CGST", model.totals.cgst);
    totalRow("SGST", model.totals.sgst);
  }
  if (model.roundOff) totalRow("Round off", model.roundOff);
  totalRow(`Gross amount (${model.currency})`, model.grossRounded, true);
  ws.addRow([]);
  if (model.currency === "INR") mergedRow(`Amount in words: ${amountToWordsIndian(model.grossRounded)}`, { bold: true });

  const bank = [
    company.bankName && `Bank: ${company.bankName}`,
    company.bankAccountName && `Account name: ${company.bankAccountName}`,
    company.bankAccountNumber && `Account no: ${company.bankAccountNumber}`,
    company.ifsc && `IFSC: ${company.ifsc}`,
    company.upiId && `UPI: ${company.upiId}`,
  ].filter(Boolean) as string[];
  if (bank.length) {
    ws.addRow([]);
    mergedRow("Bank details", { bold: true });
    for (const line of bank) mergedRow(line);
  }
  ws.addRow([]);
  mergedRow("This is a computer generated invoice.", { align: "center" });

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
