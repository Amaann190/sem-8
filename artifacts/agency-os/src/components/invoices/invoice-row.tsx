import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn, formatDateOnly } from "@/lib/utils";
import { Trash2, Download, Clock, CheckCircle, ArrowRight, Sheet, Ban } from "lucide-react";
import { formatINR } from "@/lib/money";
import type { Invoice } from "@workspace/api-client-react";
import { STATUS_CONFIG, cancelBlockedReason, overdueDays } from "./invoice-helpers";
import { clickableRow } from "@/lib/a11y";

export interface InvoiceRowProps {
  inv: Invoice;
  converting: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onOpen: (inv: Invoice) => void;
  onStatus: (inv: Invoice, status: string) => void;
  onConvert: (inv: Invoice) => void;
  onPayment: (inv: Invoice) => void;
  onExcel: (inv: Invoice) => void;
  onPdf: (inv: Invoice) => void;
  onCancel: (inv: Invoice) => void;
  onDelete: (inv: Invoice) => void;
}

export function isInvoiceDelayed(inv: Invoice): boolean {
  return inv.status !== "CANCELLED" && (inv.paymentStatus === "DELAYED_PAYMENT" || inv.status === "OVERDUE" || Number(inv.delayedDays) > 0 || overdueDays(inv) > 0);
}

export function InvoiceRow({ inv, converting, canEdit, canDelete, onOpen, onStatus, onConvert, onPayment, onExcel, onPdf, onCancel, onDelete }: InvoiceRowProps) {
  const sc = STATUS_CONFIG[inv.status ?? "DRAFT"] ?? STATUS_CONFIG.DRAFT;
  const isProforma = inv.invoiceType === "PROFORMA";
  const isCancelled = inv.status === "CANCELLED";
  const isDraft = (inv.status ?? "DRAFT") === "DRAFT";
  const isIssued = !isDraft && !isCancelled;
  const isDelayed = isInvoiceDelayed(inv);
  const daysOverdue = overdueDays(inv);
  const hasPaidInfo = inv.paidAmount !== undefined && inv.paidAmount !== null;
  const paidAmount = Number(inv.paidAmount) || 0;
  const balanceDue = inv.balanceDue !== undefined && inv.balanceDue !== null
    ? Number(inv.balanceDue) || 0
    : Math.max(0, (Number(inv.total) || 0) - paidAmount);
  const blocked = isIssued && canEdit ? cancelBlockedReason(inv) : null;

  return (
    <tr className={cn("hover:bg-muted/20 transition-colors", canEdit && "cursor-pointer", isCancelled && "opacity-70")} {...(canEdit ? clickableRow(() => onOpen(inv)) : {})}>
      <td className="px-4 py-3 font-medium font-mono text-xs whitespace-nowrap">
        {inv.number}
        {inv.originalProformaNumber && (
          <span className="block text-xs text-muted-foreground">From {inv.originalProformaNumber}</span>
        )}
      </td>
      <td className="px-4 py-3 whitespace-nowrap">
        {isProforma ? (
          <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300">
            Proforma (PI)
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300">
            Tax Invoice
          </Badge>
        )}
      </td>
      <td className="px-4 py-3 font-medium">{inv.clientName ?? "—"}</td>
      <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">{formatDateOnly(inv.invoiceDate, "dd MMM yy")}</td>
      <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">{formatDateOnly(inv.dueDate, "dd MMM yy")}</td>
      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-col gap-1 items-start">
          {canEdit && (isDraft || inv.status === "SENT" || inv.status === "VIEWED" || inv.status === "OVERDUE") ? (
            <Select value={inv.status ?? "DRAFT"} onValueChange={(v) => { if (v && v !== inv.status) onStatus(inv, v); }}>
              <SelectTrigger aria-label="Invoice status" className="h-7 text-xs w-28 border-0 bg-transparent p-0 shadow-none focus:ring-0">
                <Badge variant={sc.variant} className={cn("text-xs cursor-pointer", sc.className)}>{sc.label}</Badge>
              </SelectTrigger>
              <SelectContent>
                {/* Paid comes from recorded payments and Cancelled from the Cancel action; issued invoices cannot return to Draft. */}
                {(isDraft ? ["DRAFT", "SENT"] : ["SENT", "VIEWED", "OVERDUE"]).map((k) => (
                  <SelectItem key={k} value={k} className="text-xs">{STATUS_CONFIG[k].label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Badge variant={sc.variant} className={cn("text-xs", sc.className)}>{sc.label}</Badge>
          )}
          {isCancelled && inv.cancelReason && (
            <span className="max-w-40 truncate text-xs text-muted-foreground" title={inv.cancelReason}>
              {inv.cancelReason}
            </span>
          )}
          {isDelayed && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded dark:bg-rose-500/15 dark:text-rose-300">
              <Clock className="h-3 w-3" />
              {inv.delayedDays ? `Delayed ${inv.delayedDays}d` : daysOverdue ? `Overdue ${daysOverdue}d` : "Payment Overdue"}
            </span>
          )}
          {inv.paymentStatus === "PAID" && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle className="h-3 w-3" /> Paid
            </span>
          )}
        </div>
      </td>
      <td className={cn("px-4 py-3 text-right font-semibold font-mono text-sm whitespace-nowrap", isCancelled && "line-through")}>
        {formatINR(inv.total, { currency: inv.currency ?? undefined })}
        <span className="block text-xs text-muted-foreground font-normal">
          GST: {formatINR(inv.taxAmount, { currency: inv.currency ?? undefined })}
        </span>
      </td>
      <td className="px-4 py-3 text-right font-mono text-xs whitespace-nowrap">
        {isIssued && hasPaidInfo ? (
          <>
            <span className="block text-emerald-700 dark:text-emerald-400">{formatINR(paidAmount, { currency: inv.currency ?? undefined })}</span>
            <span className={cn("block text-xs", balanceDue > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
              Due {formatINR(balanceDue, { currency: inv.currency ?? undefined })}
            </span>
          </>
        ) : "-"}
      </td>
      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-1 justify-end">
          {isProforma && canEdit && !isCancelled && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1 border-purple-300 text-purple-700 hover:bg-purple-50 dark:border-purple-700 dark:text-purple-300 dark:hover:bg-purple-950/30"
              title="Convert to official Tax Invoice"
              disabled={converting}
              onClick={() => onConvert(inv)}
            >
              <ArrowRight className="h-3 w-3" /> Tax Invoice
            </Button>
          )}
          {isIssued && (
            <Button size="sm" variant="ghost" className="h-7 text-xs text-slate-600 dark:text-slate-300 hover:text-foreground" title="Payments, TDS and delay details" onClick={() => onPayment(inv)}>
              Payment
            </Button>
          )}
          <Button
            size="icon" variant="ghost" className="h-7 w-7 text-emerald-700 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            title="Export to Excel (.xlsx)" aria-label="Export to Excel"
            onClick={() => onExcel(inv)}
          >
            <Sheet className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="icon" variant="ghost" className="h-7 w-7 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
            title="Download Master PDF (.pdf)" aria-label="Download PDF"
            onClick={() => onPdf(inv)}
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
          {blocked ? (
            <span className="inline-flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground"
              title="An invoice with payments cannot be cancelled. Reverse its payments first, then cancel it.">
              <Ban className="h-3.5 w-3.5" /> {blocked}
            </span>
          ) : isIssued && canEdit && (
            <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-rose-700 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50"
              title="Cancel this issued invoice (reason required)" onClick={() => onCancel(inv)}>
              <Ban className="h-3.5 w-3.5" /> Cancel
            </Button>
          )}
          {isDraft && canDelete && (
            <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive" title="Delete draft" aria-label="Delete draft" onClick={() => onDelete(inv)}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}
