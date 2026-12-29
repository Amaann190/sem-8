import { useConfirm, usePromptText } from "@/components/common/confirm-dialog";
import { useState } from "react";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import {
  useGetFinancialSummary,
  getListInvoicesQueryKey, getGetFinancialSummaryQueryKey, getListClientsQueryKey,
} from "@workspace/api-client-react";
import type { Invoice } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Plus, Receipt, RefreshCw } from "lucide-react";
import { exportInvoiceToExcel, exportInvoiceToPdf } from "@/lib/invoice-excel-export";
import type { InvoiceData } from "@/lib/pdf-print";
import { formatINR } from "@/lib/money";
import { ensureCompanySettings } from "@/hooks/use-company-settings";
import { InvoiceBuilder } from "@/components/invoices/invoice-builder";
import { GstLedgerPanel } from "@/components/invoices/gst-ledger-panel";
import { AgeingPanel } from "@/components/invoices/ageing-panel";
import { InvoiceRow, isInvoiceDelayed } from "@/components/invoices/invoice-row";
import { RecordPaymentDialog } from "@/components/invoices/record-payment-dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";
import { STATUS_CONFIG } from "@/components/invoices/invoice-helpers";
import { usePagedList, usePageState } from "@/hooks/use-paged-list";
import { Pagination } from "@/components/common/pagination";
import { paginate } from "@/lib/paging";

/** The generated `Invoice` allows null line fields; the print/export model wants undefined. Same data, wider null handling. */
const toPrintable = (inv: Invoice) => inv as unknown as InvoiceData;

export default function InvoicesPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  // Expenses access can read invoices but not write them.
  const canCreate = can(user, "invoices.create");
  const canEdit = can(user, "invoices.edit");
  const canDelete = can(user, "invoices.delete");
  const confirmAction = useConfirm();
  const promptText = usePromptText();
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editInvoiceState, setEditInvoice] = useState<Invoice | null>(null);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "TAX_INVOICE" | "PROFORMA" | "DELAYED">("ALL");
  const [clientFilter, setClientFilter] = useState<{ id: string; name: string } | null>(null);
  const [paymentTargetInvoice, setPaymentTargetInvoice] = useState<Invoice | null>(null);
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [generatingRetainers, setGeneratingRetainers] = useState(false);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);

  // Status goes to the server. The Tax / Proforma / Delayed views are worked out in the browser (and sorted by due date),
  // so those load every invoice; the "All" view pages on the server (50 per page, newest first).
  const browserFilter = typeFilter !== "ALL";
  const [page, setPage] = usePageState(`${statusFilter}|${typeFilter}|${clientFilter?.id ?? ""}`);
  const { items: invoices, total: invoiceTotal, isLoading, isError, isPageChanging } = usePagedList<Invoice>("/api/invoices", {
    params: { status: statusFilter !== "ALL" ? statusFilter : undefined, clientId: clientFilter?.id },
    all: browserFilter,
    page,
  });
  const { data: summary, isLoading: summaryLoading } = useGetFinancialSummary();

  const editInvoice = editInvoiceState ? (invoices ?? []).find((inv) => inv.id === editInvoiceState.id) ?? editInvoiceState : null;

  const refreshInvoices = () => {
    qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
    qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
    qc.invalidateQueries({ queryKey: ["gst-summary"] });
  };

  const updateStatus = async (invoice: Invoice, status: string) => {
    if (statusUpdatingId) return;
    const id = invoice.id;
    // Leaving Draft issues the invoice, which cannot be undone: ask first, as the editor does.
    if ((invoice.status ?? "DRAFT") === "DRAFT" && !(await confirmAction({
      title: `Issue invoice ${invoice.number}?`,
      description: "An issued invoice cannot be deleted or have its lines edited later; it can only be cancelled.",
      confirmLabel: "Issue invoice",
      destructive: false,
    }))) return;
    setStatusUpdatingId(id);
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } });
      refreshInvoices();
      toast.success("Status updated");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to update"));
    } finally {
      setStatusUpdatingId(null);
    }
  };

  const cancelInvoice = async (invoice: Invoice) => {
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
    } catch (err) {
      toast.error(errorMessage(err, "Failed to cancel the invoice"));
    }
  };

  const convertToTaxInvoice = async (invoice: Invoice) => {
    if (convertingId) return;
    if (!(await confirmAction({
      title: `Convert Proforma ${invoice.number} to a Tax Invoice?`,
      description: "This assigns the next Tax Invoice number (INV-...) and updates the status. It cannot be undone.",
      confirmLabel: "Convert",
      destructive: false,
    }))) return;
    setConvertingId(invoice.id);
    try {
      const updated = await apiJson<{ number?: string }>(`/api/invoices/${encodeURIComponent(invoice.id)}/convert-to-tax-invoice`, { method: "POST" });
      toast.success(`Converted to Tax Invoice ${updated?.number ?? ""}!`.replace(" !", "!"));
      refreshInvoices();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to convert proforma invoice"));
    } finally {
      setConvertingId(null);
    }
  };

  const deleteInvoice = async (invoice: Invoice) => {
    if (!(await confirmAction({ title: "Delete this draft invoice?", description: "Only drafts can be deleted. Issued invoices must be cancelled instead.", confirmLabel: "Delete" }))) return;
    try {
      await apiJson(`/api/invoices/${encodeURIComponent(invoice.id)}`, { method: "DELETE" });
      toast.success("Invoice deleted");
      refreshInvoices();
    } catch (err) {
      // For example the 409 "An issued invoice cannot be deleted. Cancel it (with a reason) instead."
      toast.error(errorMessage(err, "Failed to delete"));
    }
  };

  const generateRetainers = async () => {
    if (generatingRetainers) return;
    if (!(await confirmAction({
      title: "Generate monthly retainer invoices?",
      description: "This creates a draft invoice for every active retainer client not yet billed this month, and pulls in unbilled expenses.",
      confirmLabel: "Generate",
      destructive: false,
    }))) return;
    setGeneratingRetainers(true);
    try {
      toast.info("Generating monthly retainers & pulling unbilled expenses...");
      const data = await apiJson<{ count?: number; skipped?: number }>("/api/invoices/generate-retainers", { method: "POST", body: { month: currentMonthIST() } });
      toast.success(`Generated ${data?.count ?? 0} monthly retainer invoices`, {
        description: data?.skipped ? `${data.skipped} skipped: already billed for this month.` : undefined,
      });
      refreshInvoices();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to generate retainers"));
    } finally {
      setGeneratingRetainers(false);
    }
  };

  const exportExcel = async (inv: Invoice) => {
    try {
      const company = await ensureCompanySettings(qc);
      await exportInvoiceToExcel(toPrintable(inv), company);
      toast.success("Excel Invoice downloaded!");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to export the Excel invoice"));
    }
  };

  const exportPdf = async (inv: Invoice) => {
    try {
      const company = await ensureCompanySettings(qc);
      // false = the browser blocked the popup (a toast already says so)
      if (await exportInvoiceToPdf(toPrintable(inv), company)) toast.success("Invoice opened: use Print / Save as PDF");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to download PDF invoice"));
    }
  };

  if (builderOpen) {
    return <InvoiceBuilder
      onBack={() => { setBuilderOpen(false); setEditInvoice(null); }}
      editData={editInvoice as unknown as Record<string, unknown> | null}
    />;
  }

  const filtered = (invoices ?? [])
    .filter(inv => {
      if (statusFilter !== "ALL" && inv.status !== statusFilter) return false;
      const invType = inv.invoiceType || "TAX_INVOICE";
      if (typeFilter === "TAX_INVOICE" && invType !== "TAX_INVOICE") return false;
      if (typeFilter === "PROFORMA" && invType !== "PROFORMA") return false;
      if (typeFilter === "DELAYED" && !isInvoiceDelayed(inv)) return false;
      return true;
    })
    .slice()
    .sort((a, b) => {
      if (!browserFilter) return 0; // server order (newest first) on the paged "All" view
      const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY;
      const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY;
      if (aDue !== bDue) return aDue - bDue;
      const aDate = a.invoiceDate ? new Date(a.invoiceDate).getTime() : Number.POSITIVE_INFINITY;
      const bDate = b.invoiceDate ? new Date(b.invoiceDate).getTime() : Number.POSITIVE_INFINITY;
      return aDate - bDate;
    });

  const proformaCount = (invoices ?? []).filter((i) => i.invoiceType === "PROFORMA").length;
  const delayedCount = (invoices ?? []).filter(isInvoiceDelayed).length;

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
          {canCreate && <><Button
            variant="outline"
            className="gap-2 border-success/30 text-success hover:text-success hover:bg-success/10 dark:hover:bg-success/15"
            disabled={generatingRetainers}
            onClick={generateRetainers}
          >
            <RefreshCw className="h-4 w-4" /> {generatingRetainers ? "Generating..." : "Generate Monthly Retainers"}
          </Button>
          <Button onClick={() => { setEditInvoice(null); setBuilderOpen(true); }} className="gap-2 shadow-sm">
            <Plus className="h-4 w-4" /> New Invoice / Proforma
          </Button></>}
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
              <p className="text-xl font-bold mt-1 text-emerald-700 dark:text-emerald-400">{formatINR(summary?.totalCollected ?? summary?.totalRevenue)}</p>
            </CardContent></Card>
            <Card><CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Outstanding Balance</p>
              <p className="text-xl font-bold mt-1 text-amber-700 dark:text-amber-400">{formatINR(summary?.outstanding)}</p>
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

      {/* Receivables ageing: who owes how much for how long */}
      <AgeingPanel selectedClient={clientFilter} onSelectClient={setClientFilter} />

      {/* Filter Tabs & Status Select */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 p-1 bg-muted/60 rounded-xl border border-border">
          <Button
            size="sm"
            variant={typeFilter === "ALL" ? "default" : "ghost"}
            onClick={() => setTypeFilter("ALL")}
            className="text-xs h-7 rounded-lg"
          >
            All Invoices ({invoiceTotal})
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
            Proforma (PI){browserFilter ? ` (${proformaCount})` : ""}
          </Button>
          <Button
            size="sm"
            variant={typeFilter === "DELAYED" ? "default" : "ghost"}
            onClick={() => setTypeFilter("DELAYED")}
            className={cn("text-xs h-7 rounded-lg", delayedCount > 0 && "text-rose-700 dark:text-rose-400 font-semibold")}
          >
            Overdue / Delayed{browserFilter ? ` (${delayedCount})` : ""}
          </Button>
        </div>

        <Select value={statusFilter} onValueChange={v => setStatusFilter(v ?? "ALL")}>
          <SelectTrigger aria-label="Status" className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Statuses</SelectItem>
            {Object.entries(STATUS_CONFIG).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
      ) : isError ? (
        <div className="text-center py-16 bg-muted/20 border border-dashed rounded-xl p-8">
          <p className="font-medium text-destructive">Could not load invoices</p>
          <p className="text-sm mt-1 text-muted-foreground">Check your connection or your access to invoices, then reload.</p>
        </div>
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
              {(browserFilter ? paginate(filtered, page) : filtered).map((inv) => (
                <InvoiceRow
                  key={inv.id}
                  inv={inv}
                  converting={convertingId === inv.id}
                  canEdit={canEdit}
                  canDelete={canDelete}
                  onOpen={(i) => { setEditInvoice(i); setBuilderOpen(true); }}
                  onStatus={updateStatus}
                  onConvert={convertToTaxInvoice}
                  onPayment={setPaymentTargetInvoice}
                  onExcel={exportExcel}
                  onPdf={exportPdf}
                  onCancel={cancelInvoice}
                  onDelete={deleteInvoice}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        page={page}
        total={browserFilter ? filtered.length : invoiceTotal}
        onPageChange={setPage}
        noun="invoices"
        busy={isPageChanging}
      />

      <RecordPaymentDialog
        invoice={paymentTargetInvoice}
        canEdit={canEdit}
        canReverse={canDelete}
        onClose={() => setPaymentTargetInvoice(null)}
        onChanged={() => { refreshInvoices(); qc.invalidateQueries({ queryKey: getListClientsQueryKey() }); }}
      />
    </div>
  );
}
