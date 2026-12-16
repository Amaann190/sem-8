/**
 * Excel (.xlsx), CSV and PDF export of one invoice.
 *
 * All three are built on the client from the same model (`buildInvoiceSheetModel`), so the
 * numbers match the printed invoice exactly:
 *   - EVERY line item is exported (no 18-row template, no truncation);
 *   - totals are the server's stored totals for a saved invoice (`resolveDocTotals`), and the
 *     shared per-line rule from lib/money.ts for a draft;
 *   - issuer, bank, GSTIN and logo come only from the company settings; an empty GSTIN is
 *     exported as the visible "Company GSTIN not set" warning, never a placeholder.
 */
import { csvCell, amountToWords, formatDocDate } from "./pdf-utils";
import {
  buildInvoiceHtml, invoiceIsInterState, invoiceLines, openPrintWindow, type InvoiceData,
} from "./pdf-print";
import { resolveDocTotals, toNumber } from "./money";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, companyAddressLine, type CompanySettings,
} from "../hooks/use-company-settings";

export type InvoiceExportData = InvoiceData;

type Cell = string | number;

export interface InvoiceSheetModel {
  issuerRows: string[];
  gstinMissing: boolean;
  docTitle: string;
  metaRows: Array<[string, string]>;
  billToRows: string[];
  headers: string[];
  /** Index of the last numeric-amount column in `headers` (totals are written against it). */
  amountColumns: number[];
  rows: Cell[][];
  totalsRows: Array<[string, number]>;
  bankRows: Array<[string, string]>;
  bankMissing: boolean;
  words: string;
  notes: string;
  terms: string;
  currency: string;
}

export function buildInvoiceSheetModel(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): InvoiceSheetModel {
  const currency = inv.currency || "INR";
  const lines = invoiceLines(inv);
  const interState = invoiceIsInterState(inv, company);
  const t = resolveDocTotals({ ...inv, lineItems: lines }, { interState });
  const placeOfSupply = inv.placeOfSupply || inv.clientState || "";

  const gstin = company.gstin.trim();
  const issuerRows = [
    company.legalName.trim() || "Company name not set: Settings > Company",
    companyAddressLine(company),
    gstin ? `GSTIN/UIN: ${gstin}` : COMPANY_GSTIN_WARNING,
    company.pan.trim() ? `PAN: ${company.pan.trim()}` : "",
    [company.email, company.phone, company.website].map((v) => v.trim()).filter(Boolean).join(" | "),
  ].filter(Boolean);

  const headers = ["S.No", "Description", "HSN/SAC", "Qty", "Rate", "Amount", "Discount", "Taxable", "Tax %"];
  if (interState) headers.push("IGST");
  else headers.push("CGST", "SGST");
  headers.push("Line Total");

  const rows: Cell[][] = lines.map((item, i) => {
    const c = t.lines[i];
    const row: Cell[] = [
      i + 1,
      item.description || "",
      item.hsnSac || "",
      toNumber(item.qty, 1),
      toNumber(item.unitPrice, c.lineSubtotal),
      c.lineSubtotal,
      c.lineDiscount + c.discountShare,
      c.taxable,
      c.taxPercent,
    ];
    if (interState) row.push(c.igst);
    else row.push(c.cgst, c.sgst);
    row.push(c.total);
    return row;
  });

  const totalsRows: Array<[string, number]> = [["Subtotal", t.subtotal]];
  if (t.discount > 0) totalsRows.push(["Discount", -t.discount]);
  totalsRows.push(["Taxable value", t.taxable]);
  if (interState) totalsRows.push(["IGST", t.igst]);
  else totalsRows.push(["CGST", t.cgst], ["SGST", t.sgst]);
  if (t.roundOff !== 0) totalsRows.push(["Round off", t.roundOff]);
  totalsRows.push([`Total (${currency})`, t.total]);

  const bankRows: Array<[string, string]> = ([
    ["Account name", company.bankAccountName],
    ["Bank", company.bankName],
    ["Account no", company.bankAccountNumber],
    ["IFSC", company.ifsc],
    ["UPI", company.upiId],
  ] as Array<[string, string]>).filter(([, v]) => v.trim());

  const address = [inv.billingAddress || (inv as any).clientAddress, inv.clientCity, inv.clientState, inv.clientPostalCode]
    .filter(Boolean).join(", ");
  const billToRows = [
    inv.clientName || "",
    address,
    `Place of supply: ${placeOfSupply || "—"}`,
    `GSTIN/UIN: ${(inv.clientGstin || "").trim() || "Unregistered"}`,
  ].filter(Boolean);

  return {
    issuerRows,
    gstinMissing: !gstin,
    docTitle: inv.invoiceType === "PROFORMA" ? "PROFORMA INVOICE" : "TAX INVOICE",
    metaRows: [
      ["Invoice No", inv.number || (inv as any).invoiceNumber || "—"],
      ["Date", formatDocDate(inv.invoiceDate)],
      ["Due Date", formatDocDate(inv.dueDate)],
      ["Currency", currency],
    ],
    billToRows,
    headers,
    amountColumns: headers.map((h, i) => (["Rate", "Amount", "Discount", "Taxable", "CGST", "SGST", "IGST", "Line Total"].includes(h) ? i : -1)).filter((i) => i >= 0),
    rows,
    totalsRows,
    bankRows,
    bankMissing: bankRows.length === 0,
    words: t.total !== 0 ? amountToWords(t.total, currency) : "",
    notes: inv.notes || "",
    terms: inv.termsAndConditions || "",
    currency,
  };
}

function safeFilePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function invoiceFilename(inv: InvoiceData, ext: string): string {
  const number = safeFilePart(String(inv.number || (inv as any).invoiceNumber || "draft"));
  const client = safeFilePart(String(inv.clientName || "Client"));
  return `Invoice_${number}_${client}.${ext}`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** The CSV text for an invoice (BOM + CRLF, formula-safe cells). Exported for tests. */
export function buildInvoiceCsv(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): string {
  const m = buildInvoiceSheetModel(inv, company);
  const out: string[][] = [];
  const text = (v: unknown) => csvCell(v);
  const line = (...cells: Cell[]) => out.push(cells.map((c) => (typeof c === "number" ? c.toFixed(2) : text(c))));
  m.issuerRows.forEach((r) => line(r));
  line("");
  line(m.docTitle);
  m.metaRows.forEach(([k, v]) => line(k, v));
  line("");
  line("Bill To");
  m.billToRows.forEach((r) => line(r));
  line("");
  out.push(m.headers.map(text));
  for (const row of m.rows) {
    out.push(row.map((c, i) => (i === 0 || typeof c === "string" ? text(c) : toNumber(c).toFixed(2))));
  }
  line("");
  const labelCol = Math.max(0, m.headers.length - 2);
  for (const [label, value] of m.totalsRows) {
    const cells: Cell[] = new Array(m.headers.length).fill("");
    cells[labelCol] = label;
    cells[m.headers.length - 1] = value;
    line(...cells);
  }
  line("");
  if (m.words) line("Amount in words", m.words);
  if (m.bankMissing) line("Bank details not set: Settings > Company");
  m.bankRows.forEach(([k, v]) => line(k, v));
  if (m.notes) line("Notes", m.notes);
  if (m.terms) line("Terms and conditions", m.terms);
  return "﻿" + out.map((r) => r.join(",")).join("\r\n");
}

/** Downloads the CSV representation of the invoice (every line item). */
export async function exportInvoiceToCsv(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): Promise<void> {
  const blob = new Blob([buildInvoiceCsv(inv, company)], { type: "text/csv;charset=utf-8;" });
  downloadBlob(blob, invoiceFilename(inv, "csv"));
}

/** Downloads an .xlsx workbook with every line item and the same totals as the printed invoice. */
export async function exportInvoiceToExcel(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): Promise<void> {
  const { default: ExcelJS } = await import("exceljs");
  const m = buildInvoiceSheetModel(inv, company);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Invoice");
  const NUM = "#,##0.00";
  const lastCol = m.headers.length;

  ws.columns = m.headers.map((h) => ({
    width: h === "Description" ? 44 : h === "S.No" ? 6 : h === "HSN/SAC" ? 12 : h === "Qty" || h === "Tax %" ? 8 : 15,
  }));

  const textRow = (value: string, opts: { bold?: boolean; size?: number; color?: string } = {}) => {
    const row = ws.addRow([value]);
    ws.mergeCells(row.number, 1, row.number, lastCol);
    row.getCell(1).font = { bold: !!opts.bold, size: opts.size ?? 11, color: opts.color ? { argb: opts.color } : undefined };
    row.getCell(1).alignment = { wrapText: true, vertical: "top" };
    return row;
  };

  m.issuerRows.forEach((r, i) => {
    const isWarn = m.gstinMissing && r === COMPANY_GSTIN_WARNING;
    textRow(r, { bold: i === 0 || isWarn, size: i === 0 ? 14 : 11, color: isWarn ? "FFB91C1C" : undefined });
  });
  ws.addRow([]);
  textRow(m.docTitle, { bold: true, size: 13 });
  for (const [k, v] of m.metaRows) {
    const row = ws.addRow([k, v]);
    row.getCell(1).font = { bold: true };
  }
  ws.addRow([]);
  textRow("Bill To", { bold: true });
  m.billToRows.forEach((r) => textRow(r));
  ws.addRow([]);

  const head = ws.addRow(m.headers);
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A1A54" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
  for (const r of m.rows) {
    const row = ws.addRow(r);
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
    m.amountColumns.forEach((i) => { row.getCell(i + 1).numFmt = NUM; });
  }
  ws.addRow([]);

  m.totalsRows.forEach(([label, value], i) => {
    const row = ws.addRow([]);
    row.getCell(lastCol - 1).value = label;
    row.getCell(lastCol).value = value;
    row.getCell(lastCol).numFmt = NUM;
    const isTotal = i === m.totalsRows.length - 1;
    row.getCell(lastCol - 1).font = { bold: isTotal };
    row.getCell(lastCol).font = { bold: isTotal };
  });
  ws.addRow([]);
  if (m.words) textRow(`Amount in words: ${m.words}`, { bold: true });
  if (m.bankMissing) textRow("Bank details not set: Settings > Company", { bold: true, color: "FFB91C1C" });
  else {
    textRow("Bank details", { bold: true });
    m.bankRows.forEach(([k, v]) => textRow(`${k}: ${v}`));
  }
  if (m.notes) textRow(`Notes: ${m.notes}`);
  if (m.terms) textRow(`Terms and conditions: ${m.terms}`);

  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    invoiceFilename(inv, "xlsx"),
  );
}

/**
 * Opens the printable invoice (Save as PDF). It is built on the client from the same
 * model as the Excel and CSV export, so a 40-line invoice prints all 40 lines over 3 sheets.
 */
export async function exportInvoiceToPdf(inv: InvoiceData, company: CompanySettings = EMPTY_COMPANY): Promise<void> {
  openPrintWindow(buildInvoiceHtml(inv, company), invoiceFilename(inv, "pdf").replace(/\.pdf$/, ""));
}

