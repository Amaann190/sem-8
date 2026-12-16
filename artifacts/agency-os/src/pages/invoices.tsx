import { useConfirm, usePromptText } from "@/components/common/confirm-dialog";
import { useState } from "react";
import {
  useListInvoices, useGetFinancialSummary,
  getListInvoicesQueryKey, getGetFinancialSummaryQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Plus, Trash2, Receipt, Download, RefreshCw, Clock, CheckCircle, ArrowRight, Sheet, Ban } from "lucide-react";
import { format } from "date-fns";
import { exportInvoiceToExcel, exportInvoiceToPdf } from "@/lib/invoice-excel-export";
import { formatINR } from "@/lib/money";
import { ensureCompanySettings } from "@/hooks/use-company-settings";
import { InvoiceBuilder } from "@/components/invoices/invoice-builder";
import { GstLedgerPanel } from "@/components/invoices/gst-ledger-panel";
import { apiJson } from "@/lib/api-json";
import { STATUS_CONFIG, sym, authHeaders, cancelBlockedReason } from "@/components/invoices/invoice-helpers";

export default function InvoicesPage() {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const promptText = usePromptText();
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editInvoiceState, setEditInvoice] = useState<Record<string, unknown> | null>(null);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "TAX_INVOICE" | "PROFORMA" | "DELAYED">("ALL");

  // Payment Recording State
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [paymentTargetInvoice, setPaymentTargetInvoice] = useState<any>(null);
  const [paymentStatus, setPaymentStatus] = useState("PAID");
  const [delayedDays, setDelayedDays] = useState(0);
  const [paymentNotes, setPaymentNotes] = useState("");

  // Convert Proforma State
  const [convertingId, setConvertingId] = useState<string | null>(null);

  const { data: invoices, isLoading } = useListInvoices();
  const { data: summary, isLoading: summaryLoading } = useGetFinancialSummary();

  const editInvoice = editInvoiceState ? (invoices ?? []).find(inv => inv.id === editInvoiceState.id) as any || editInvoiceState : null;

  const refreshInvoices = () => {
    qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
    qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
    qc.invalidateQueries({ queryKey: ["gst-summary"] });
  };

  const updateStatus = async (id: string, status: string) => {
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } });
      refreshInvoices();
      toast.success("Status updated");
    } catch (err: any) { toast.error(err?.message || "Failed to update"); }
  };

  const cancelInvoice = async (invoice: any) => {
    const reason = await promptText({
      title: `Cancel invoice ${invoice.number}?`,
      description: "A cancelled invoice stays on record but is removed from GST output and revenue. It cannot be edited, paid or reinstated; issue a new invoice if needed. An invoice with payments must have them reversed first.",
      inputLabel: "Reason for cancelling",
      inputPlaceholder: "For example: wrong client billed",
      required: true,
      confirmLabel: "Cancel invoice",
    });
    if (reason === null) return;
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(invoice.id)}/cancel`, { method: "POST", body: { reason } });
      toast.success(`Invoice ${invoice.number} cancelled`);
      refreshInvoices();
    } catch (err: any) {
      toast.error(err?.message || "Failed to cancel the invoice");
    }
  };

  const convertToTaxInvoice = async (invoice: any) => {
    if (!(await confirmAction({
      title: `Convert Proforma ${invoice.number} to a Tax Invoice?`,
      description: "This assigns the next Tax Invoice number (INV-...) and updates the status. It cannot be undone.",
      confirmLabel: "Convert",
      destructive: false,
    }))) return;
    setConvertingId(invoice.id);
    try {
      const res = await fetch(`/api/invoices/${invoice.id}/convert-to-tax-invoice`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      toast.success(`Converted to Tax Invoice ${updated.number}!`);
      qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
      qc.invalidateQueries({ queryKey: ["gst-summary"] });
    } catch {
      toast.error("Failed to convert proforma invoice");
    } finally {
      setConvertingId(null);
    }
  };

  const handleRecordPayment = async () => {
    if (!paymentTargetInvoice) return;
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(paymentTargetInvoice.id)}/payment`, {
        method: "PATCH",
        body: { paymentStatus, delayedDays: Number(delayedDays) || 0, paymentNotes },
      });
      toast.success("Payment status updated!");
      setPaymentDialogOpen(false);
      setPaymentTargetInvoice(null);
      refreshInvoices();
    } catch (err: any) {
      toast.error(err?.message || "Failed to record payment");
    }
  };

  const deleteInvoice = async (id: string) => {
    if (!(await confirmAction({ title: "Delete this draft invoice?", description: "Only drafts can be deleted. Issued invoices must be cancelled instead.", confirmLabel: "Delete" }))) return;
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast.success("Invoice deleted");
      refreshInvoices();
    } catch (err: any) {
      // For example the 409 "An issued invoice cannot be deleted. Cancel it (with a reason) instead."
      toast.error(err?.message || "Failed to delete");
    }
  };

  if (builderOpen) {
    return <InvoiceBuilder
      onBack={() => { setBuilderOpen(false); setEditInvoice(null); }}
      editData={editInvoice}
    />;
  }

  const filtered = (invoices ?? [])
    .filter(inv => {
      if (statusFilter !== "ALL" && inv.status !== statusFilter) return false;
      const invType = (inv as any).invoiceType || "TAX_INVOICE";
      const isDelayed = (inv as any).paymentStatus === "DELAYED_PAYMENT" || inv.status === "OVERDUE" || (Number((inv as any).delayedDays) > 0);
      if (typeFilter === "TAX_INVOICE" && invType !== "TAX_INVOICE") return false;
      if (typeFilter === "PROFORMA" && invType !== "PROFORMA") return false;
      if (typeFilter === "DELAYED" && !isDelayed) return false;
      return true;
    })
    .slice()
    .sort((a, b) => {
      const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY;
      const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY;
      if (aDue !== bDue) return aDue - bDue;
      const aDate = a.invoiceDate ? new Date(a.invoiceDate).getTime() : Number.POSITIVE_INFINITY;
      const bDate = b.invoiceDate ? new Date(b.invoiceDate).getTime() : Number.POSITIVE_INFINITY;
      return aDate - bDate;
    });

  const proformaCount = (invoices ?? []).filter((i: any) => i.invoiceType === "PROFORMA").length;
  const delayedCount = (invoices ?? []).filter((i: any) => i.paymentStatus === "DELAYED_PAYMENT" || i.status === "OVERDUE" || Number(i.delayedDays) > 0).length;

  return (
    <div className="p-6 animated-fade-in space-y-5">
      {/* Page Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
            <Receipt className="h-6 w-6 text-primary" /> Invoices & GST Accounting
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Manage Tax Invoices, Proforma Invoices (PI), GST Collections, and Client Payment Delays.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            className="gap-2 border-emerald-500/30 text-emerald-600 hover:bg-emerald-50"
            onClick={async () => {
              if (!(await confirmAction({
                title: "Generate monthly retainer invoices?",
                description: "This creates a retainer invoice for every active retainer client and pulls in unbilled expenses. Running it twice can create duplicate invoices.",
                confirmLabel: "Generate",
                destructive: false,
              }))) return;
              try {
                toast.info("Generating monthly retainers & pulling unbilled expenses...");
                const res = await fetch("/api/invoices/generate-retainers", {
                  method: "POST",
                  headers: authHeaders(true),
                  body: JSON.stringify({}),
                });
                if (!res.ok) throw new Error("Failed to generate retainers");
                const data = await res.json();
                toast.success(`🎉 Generated ${data.count} monthly retainer invoices!`);
                qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
                qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
              } catch (err: any) {
                toast.error(err.message || "Failed to generate retainers");
              }
            }}
          >
            <RefreshCw className="h-4 w-4" /> Generate Monthly Retainers
          </Button>
          <Button onClick={() => { setEditInvoice(null); setBuilderOpen(true); }} className="gap-2 shadow-sm">
            <Plus className="h-4 w-4" /> New Invoice / Proforma
          </Button>
        </div>
      </div>

      {/* GST ledger: output, ITC and net for a chosen month or financial-year quarter */}
      <GstLedgerPanel />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {summaryLoading ? Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />) : (
          <>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Billed (issued invoices)</p>
              <p className="text-xl font-bold mt-1">{formatINR(summary?.totalBilled)}</p>
            </CardContent></Card>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Collected (payments)</p>
              <p className="text-xl font-bold mt-1 text-emerald-600">{formatINR(summary?.totalCollected ?? summary?.totalRevenue)}</p>
            </CardContent></Card>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Outstanding Balance</p>
              <p className="text-xl font-bold mt-1 text-amber-600">{formatINR(summary?.outstanding)}</p>
            </CardContent></Card>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Overdue Payments</p>
              <p className="text-xl font-bold mt-1 text-destructive">{formatINR(summary?.overdue)}</p>
            </CardContent></Card>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Paid Invoices</p>
              <p className="text-xl font-bold mt-1">{summary?.paidCount ?? 0} / {summary?.invoiceCount ?? 0}</p>
            </CardContent></Card>
          </>
        )}
      </div>

      {/* Filter Tabs & Status Select */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 p-1 bg-muted/60 rounded-xl border border-border">
          <Button
            size="sm"
            variant={typeFilter === "ALL" ? "default" : "ghost"}
            onClick={() => setTypeFilter("ALL")}
            className="text-xs h-7 rounded-lg"
          >
            All Invoices ({invoices?.length ?? 0})
          </Button>
          <Button
            size="sm"
            variant={typeFilter === "TAX_INVOICE" ? "default" : "ghost"}
            onClick={() => setTypeFilter("TAX_INVOICE")}
            className="text-xs h-7 rounded-lg"
          >
            Tax Invoices
          </Button>
          <Button
            size="sm"
            variant={typeFilter === "PROFORMA" ? "default" : "ghost"}
            onClick={() => setTypeFilter("PROFORMA")}
            className="text-xs h-7 rounded-lg"
          >
            Proforma (PI) ({proformaCount})
          </Button>
          <Button
            size="sm"
            variant={typeFilter === "DELAYED" ? "default" : "ghost"}
            onClick={() => setTypeFilter("DELAYED")}
            className={cn("text-xs h-7 rounded-lg", delayedCount > 0 && "text-rose-600 font-semibold")}
          >
            Delayed Payments ({delayedCount})
          </Button>
        </div>

        <Select value={statusFilter} onValueChange={v => setStatusFilter(v ?? "ALL")}>
          <SelectTrigger className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Statuses</SelectItem>
            {Object.entries(STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-muted/20 border border-dashed rounded-xl p-8">
          <Receipt className="h-12 w-12 mx-auto mb-3 opacity-30 text-primary" />
          <p className="font-medium text-foreground">No invoices match your filter</p>
          <p className="text-sm mt-1">Create a Tax Invoice or Proforma Invoice to get started.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-border overflow-x-auto bg-card shadow-xs">
          <table className="w-full min-w-[960px] text-sm">
            <thead className="bg-muted/50 border-b border-border">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Invoice #</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Type</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Client</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Date</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Due Date</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Status / Delay</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Total</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Paid / Balance</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((inv: any) => {
                const sc = STATUS_CONFIG[inv.status ?? "DRAFT"] ?? STATUS_CONFIG.DRAFT;
                const currSym = sym(inv.currency ?? "INR");
                const isProforma = inv.invoiceType === "PROFORMA";
                const isCancelled = inv.status === "CANCELLED";
                const isDraft = (inv.status ?? "DRAFT") === "DRAFT";
                const isIssued = !isDraft && !isCancelled;
                const isDelayed = !isCancelled && (inv.paymentStatus === "DELAYED_PAYMENT" || inv.status === "OVERDUE" || Number(inv.delayedDays) > 0);
                const hasPaidInfo = inv.paidAmount !== undefined && inv.paidAmount !== null;
                const paidAmount = Number(inv.paidAmount) || 0;
                const balanceDue = inv.balanceDue !== undefined && inv.balanceDue !== null
                  ? Number(inv.balanceDue) || 0
                  : Math.max(0, (Number(inv.total) || 0) - paidAmount);

                return (
                  <tr key={inv.id} className={cn("hover:bg-muted/20 transition-colors cursor-pointer", isCancelled && "opacity-70")}
                    onClick={() => { setEditInvoice(inv as unknown as Record<string, unknown>); setBuilderOpen(true); }}>
                    <td className="px-4 py-3 font-medium font-mono text-xs whitespace-nowrap">
                      {inv.number}
                      {inv.originalProformaNumber && (
                        <span className="block text-[10px] text-muted-foreground">From {inv.originalProformaNumber}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {isProforma ? (
                        <Badge variant="outline" className="text-[11px] bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300">
                          Proforma (PI)
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[11px] bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300">
                          Tax Invoice
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 font-medium">{inv.clientName ?? "—"}</td>
                    <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                      {inv.invoiceDate ? format(new Date(inv.invoiceDate), "dd MMM yy") : "—"}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                      {inv.dueDate ? format(new Date(inv.dueDate), "dd MMM yy") : "—"}
                    </td>
                    <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                      <div className="flex flex-col gap-1 items-start">
                        {isDraft || inv.status === "SENT" || inv.status === "VIEWED" || inv.status === "OVERDUE" ? (
                          <Select value={inv.status ?? "DRAFT"} onValueChange={v => { if (v && v !== inv.status) updateStatus(inv.id, v); }}>
                            <SelectTrigger className="h-7 text-xs w-28 border-0 bg-transparent p-0 shadow-none focus:ring-0">
                              <Badge variant={sc.variant} className={cn("text-xs cursor-pointer", sc.className)}>{sc.label}</Badge>
                            </SelectTrigger>
                            <SelectContent>
                              {/* Paid comes from recorded payments and Cancelled from the Cancel action; issued invoices cannot return to Draft. */}
                              {(isDraft ? ["DRAFT", "SENT"] : ["SENT", "VIEWED", "OVERDUE"]).map(k => (
                                <SelectItem key={k} value={k} className="text-xs">{STATUS_CONFIG[k].label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Badge variant={sc.variant} className={cn("text-xs", sc.className)}>{sc.label}</Badge>
                        )}
                        {isCancelled && inv.cancelReason && (
                          <span className="max-w-40 truncate text-[10px] text-muted-foreground" title={inv.cancelReason}>
                            {inv.cancelReason}
                          </span>
                        )}

                        {isDelayed && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded">
                            <Clock className="h-3 w-3" />
                            {inv.delayedDays ? `Delayed ${inv.delayedDays}d` : "Payment Overdue"}
                          </span>
                        )}
                        {inv.paymentStatus === "PAID" && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                            <CheckCircle className="h-3 w-3" /> Paid
                          </span>
                        )}
                      </div>
                    </td>
                    <td className={cn("px-4 py-3 text-right font-semibold font-mono text-sm whitespace-nowrap", isCancelled && "line-through")}>
                      {formatINR(inv.total, { currency: inv.currency })}
                      <span className="block text-[10px] text-muted-foreground font-normal">
                        GST: {formatINR(inv.taxAmount, { currency: inv.currency })}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs whitespace-nowrap">
                      {isIssued && hasPaidInfo ? (
                        <>
                          <span className="block text-emerald-600">{formatINR(paidAmount, { currency: inv.currency })}</span>
                          <span className={cn("block text-[10px]", balanceDue > 0 ? "text-amber-600" : "text-muted-foreground")}>
                            Due {formatINR(balanceDue, { currency: inv.currency })}
                          </span>
                        </>
                      ) : "-"}
                    </td>
                    <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center gap-1 justify-end">
                        {isProforma && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs gap-1 border-purple-300 text-purple-700 hover:bg-purple-50"
                            title="Convert to official Tax Invoice"
                            disabled={convertingId === inv.id}
                            onClick={() => convertToTaxInvoice(inv)}
                          >
                            <ArrowRight className="h-3 w-3" /> Tax Invoice
                          </Button>
                        )}
                        {isIssued && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs text-slate-600 hover:text-foreground"
                          title="Record Payment & Delay Details"
                          onClick={() => {
                            setPaymentTargetInvoice(inv);
                            setPaymentStatus(inv.paymentStatus || "PAID");
                            setDelayedDays(Number(inv.delayedDays) || 0);
                            setPaymentNotes(inv.paymentNotes || "");
                            setPaymentDialogOpen(true);
                          }}
                        >
                          Payment
                        </Button>
                        )}
                        <Button
                          size="icon" variant="ghost" className="h-7 w-7 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                          title="Export to Excel (.xlsx)"
                          onClick={async () => {
                            try {
                              const company = await ensureCompanySettings(qc);
                              await exportInvoiceToExcel(inv as any, company);
                              toast.success("Excel Invoice downloaded!");
                            } catch (err: any) {
                              toast.error(err?.message || "Failed to export the Excel invoice");
                            }
                          }}
                        >
                          <Sheet className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="icon" variant="ghost" className="h-7 w-7 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                          title="Download Master PDF (.pdf)"
                          onClick={async () => {
                            try {
                              const company = await ensureCompanySettings(qc);
                              await exportInvoiceToPdf(inv as any, company);
                              toast.success("Invoice opened: use Print / Save as PDF");
                            } catch (err: any) {
                              toast.error(err?.message || "Failed to download PDF invoice");
                            }
                          }}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                        {isIssued && cancelBlockedReason(inv as any) ? (
                          <span className="inline-flex h-7 items-center gap-1 px-2 text-[10px] text-muted-foreground"
                            title="An invoice with payments cannot be cancelled. Reverse its payments first, then cancel it.">
                            <Ban className="h-3.5 w-3.5" /> {cancelBlockedReason(inv as any)}
                          </span>
                        ) : isIssued && (
                          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                            title="Cancel this issued invoice (reason required)"
                            onClick={() => cancelInvoice(inv)}>
                            <Ban className="h-3.5 w-3.5" /> Cancel
                          </Button>
                        )}
                        {isDraft && (
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive"
                            title="Delete draft"
                            onClick={() => deleteInvoice(inv.id)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Record Payment Dialog */}
      <Dialog open={paymentDialogOpen} onOpenChange={setPaymentDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Record Payment: {paymentTargetInvoice?.number}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 mt-2">
            <div className="p-3 bg-muted rounded-lg text-xs space-y-1">
              <p><span className="text-muted-foreground">Client:</span> <span className="font-semibold">{paymentTargetInvoice?.clientName}</span></p>
              <p><span className="text-muted-foreground">Total Due:</span> <span className="font-mono font-bold">{formatINR(paymentTargetInvoice?.total, { currency: paymentTargetInvoice?.currency })}</span></p>
              <p><span className="text-muted-foreground">Due Date:</span> <span>{paymentTargetInvoice?.dueDate || "Not set"}</span></p>
            </div>

            <div className="space-y-1.5">
              <Label>Payment Status *</Label>
              <Select value={paymentStatus} onValueChange={setPaymentStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PAID">Paid in Full</SelectItem>
                  <SelectItem value="DELAYED_PAYMENT">Delayed Payment Received</SelectItem>
                  <SelectItem value="PARTIALLY_PAID">Partially Paid</SelectItem>
                  <SelectItem value="OVERDUE">Payment Overdue</SelectItem>
                  <SelectItem value="PENDING">Pending Payment</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Payment Delay (Days past Due Date)</Label>
              <Input
                type="number"
                min="0"
                placeholder="0"
                value={delayedDays}
                onChange={e => setDelayedDays(parseInt(e.target.value, 10) || 0)}
              />
              <p className="text-[11px] text-muted-foreground">
                If the client delayed payment past due date, enter delay days to update their payment behavior flags automatically.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label>Payment Notes / Transaction ID</Label>
              <Textarea
                rows={2}
                placeholder="e.g. Received via NEFT ref #AX9824, promised remaining balance next Monday"
                value={paymentNotes}
                onChange={e => setPaymentNotes(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setPaymentDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleRecordPayment}>Save Payment Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
