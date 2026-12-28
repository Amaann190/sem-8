import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, Loader2, Pencil, Receipt, Trash2 } from "lucide-react";
import type { PurchaseOrder, Client } from "@workspace/api-client-react";
import { formatINR, resolveDocTotals, resolveInterState } from "@/lib/money";
import { formatDateOnly } from "@/lib/utils";
import { COMPANY_GSTIN_WARNING, type CompanySettings } from "@/hooks/use-company-settings";
import { PoStatusSelect } from "./po-status-select";
import { canLogReceipt, type LineItem } from "./po-common";

export function PoDetailView({
  po,
  company,
  vendor,
  downloading,
  statusPending,
  onBack,
  onStatus,
  onDownload,
  onEdit,
  onDelete,
  onLogReceipt,
}: {
  po: PurchaseOrder;
  company: CompanySettings;
  vendor?: Client;
  downloading: boolean;
  statusPending: boolean;
  onBack: () => void;
  onStatus: (status: string) => void;
  onDownload: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onLogReceipt: () => void;
}) {
  const items = (po.lineItems as unknown as LineItem[] | null) ?? [];
  const detailTotals = resolveDocTotals(
    { ...po, lineItems: items },
    {
      interState: resolveInterState({
        companyStateCode: company.stateCode,
        companyState: company.state,
        companyGstin: company.gstin,
        supplyState: vendor?.state,
        supplyGstin: po.vendorGstin || vendor?.gstin,
      }),
    },
  );
  const received = po.status === "RECEIVED" || po.status === "PARTIALLY_RECEIVED";
  const cancelled = po.status === "CANCELLED";
  return (
    <div className="p-6 space-y-6 animated-fade-in">
      <div className="flex items-center gap-3 flex-wrap">
        <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
        <h1 className="text-xl font-bold font-heading">{po.number ?? "Purchase Order"}</h1>
        <PoStatusSelect status={po.status} disabled={statusPending} widthClass="w-40" onChange={onStatus} />
        <div className="ml-auto flex gap-2 flex-wrap">
          {canLogReceipt(po) && (
            <Button variant="outline" size="sm" onClick={onLogReceipt}>
              <Receipt className="h-3.5 w-3.5 mr-1.5" /> Log Receipt
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={downloading} onClick={onDownload}>
            {downloading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Download className="h-3.5 w-3.5 mr-1.5" />}
            Download PDF
          </Button>
          {!cancelled && !received && (
            <Button variant="outline" size="sm" onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5 mr-1.5" /> Edit
            </Button>
          )}
          {!received && (
            <Button variant="destructive" size="sm" onClick={onDelete}>
              <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card><CardContent className="p-5 space-y-2">
          <p className="text-xs font-semibold uppercase text-muted-foreground tracking-wider">Order Details</p>
          {po.orderDate && <p className="text-sm"><span className="font-medium">Order Date:</span> {formatDateOnly(po.orderDate, "dd MMM yyyy")}</p>}
          {po.deliveryDate && <p className="text-sm"><span className="font-medium">Delivery Date:</span> {formatDateOnly(po.deliveryDate, "dd MMM yyyy")}</p>}
          <p className="text-sm"><span className="font-medium">Company GSTIN:</span> {company.gstin || <span className="text-destructive font-semibold">{COMPANY_GSTIN_WARNING}</span>}</p>
          {po.vendorGstin && <p className="text-sm"><span className="font-medium">Vendor GSTIN:</span> {po.vendorGstin}</p>}
          {po.receiptNumber && (
            <p className="text-sm">
              <span className="font-medium">Receipt:</span> <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">{po.receiptNumber}</Badge>
              {po.receiptDate && <span className="text-muted-foreground"> on {formatDateOnly(po.receiptDate, "dd MMM yyyy")}</span>}
            </p>
          )}
        </CardContent></Card>
        <Card><CardContent className="p-5 space-y-2">
          <p className="text-xs font-semibold uppercase text-muted-foreground tracking-wider">Vendor / Client</p>
          <p className="text-sm font-medium">{po.clientName ?? po.vendorNameSnapshot ?? "—"}</p>
          {po.billingAddress && <p className="text-sm text-muted-foreground">{po.billingAddress}</p>}
        </CardContent></Card>
      </div>

      <Card><CardContent className="p-0 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50">
              <TableHead>Description</TableHead>
              <TableHead>HSN/SAC</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Unit Price</TableHead>
              <TableHead className="text-right">Tax %</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item, i) => {
              const calc = detailTotals.lines[i];
              return (
                <TableRow key={i}>
                  <TableCell className="font-medium">{item.description}</TableCell>
                  <TableCell className="text-muted-foreground">{item.hsnSac ?? "—"}</TableCell>
                  <TableCell className="text-right">{item.qty}</TableCell>
                  <TableCell className="text-right">{formatINR(item.unitPrice)}</TableCell>
                  <TableCell className="text-right">{item.taxPercent}%</TableCell>
                  <TableCell className="text-right font-medium">{formatINR(calc?.total)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <div className="p-5 border-t space-y-1.5 text-sm text-right">
          <p>Subtotal: <span className="font-medium ml-2">{formatINR(po.subtotal)}</span></p>
          <p>Tax: <span className="font-medium ml-2">{formatINR(po.taxAmount)}</span></p>
          <p className="text-lg font-bold text-foreground">Total: {formatINR(po.total)}</p>
        </div>
      </CardContent></Card>

      {po.notes && (
        <Card><CardContent className="p-5">
          <p className="text-xs font-semibold uppercase text-muted-foreground tracking-wider mb-2">Notes</p>
          <p className="text-sm text-muted-foreground">{po.notes}</p>
        </CardContent></Card>
      )}
    </div>
  );
}
