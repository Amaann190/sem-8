import { useConfirm } from "@/components/common/confirm-dialog";
import { useState } from "react";
import {
  useDeleteQuotation, useUpdateQuotation,
  useConvertQuotationToInvoice, getListQuotationsQueryKey, getListInvoicesQueryKey,
} from "@workspace/api-client-react";
import type { Quotation } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Trash2, FileText, ArrowRight, Download } from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { openPrintWindow, buildQuotationHtml, type QuotationData } from "@/lib/pdf-print";
import { formatINR, pluralize } from "@/lib/money";
import { ensureCompanySettings } from "@/hooks/use-company-settings";
import { QuotationEditor } from "@/components/quotations/quotation-editor";
import { STATUS_CONFIG } from "@/components/quotations/quotation-helpers";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import { clickableRow } from "@/lib/a11y";
import { usePagedList, usePageState } from "@/hooks/use-paged-list";
import { Pagination } from "@/components/common/pagination";
import { paginate } from "@/lib/paging";

export default function QuotationsPage() {
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "editor">("list");
  const [editingRowState, setEditingRow] = useState<Quotation | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState("ALL");

  // "All statuses" pages on the server (50 per page); a status filter is applied in the browser, so it loads every row.
  const browserFilter = statusFilter !== "ALL";
  const [page, setPage] = usePageState(statusFilter);
  const { user } = useAuth();
  const { items: quotations, total: quotationTotal, isLoading, isError, isPageChanging } = usePagedList<Quotation>("/api/quotations", {
    all: browserFilter,
    page,
  });

  const editingRow = editingRowState ? (quotations ?? []).find((q) => q.id === editingRowState.id) ?? editingRowState : undefined;

  const confirmAction = useConfirm();
  const deleteMutation = useDeleteQuotation({
    mutation: {
      onSuccess: () => {
        toast.success("Quotation deleted");
        qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Could not delete the quotation")),
    },
  });

  const updateMutation = useUpdateQuotation({
    mutation: {
      onSuccess: () => {
        toast.success("Status updated");
        qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Could not update the status")),
    },
  });

  const convertMutation = useConvertQuotationToInvoice({
    mutation: {
      onSuccess: () => {
        toast.success("Draft tax invoice created. Open Invoices to issue it.");
        qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
        qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Conversion failed")),
    },
  });

  const [convertingProformaId, setConvertingProformaId] = useState<string | null>(null);
  const convertToProforma = async (id: string) => {
    if (convertingProformaId) return;
    setConvertingProformaId(id);
    try {
      const inv = await apiJson<{ number?: string }>(`/api/quotations/${encodeURIComponent(id)}/convert-to-proforma-invoice`, { method: "POST" });
      toast.success(`Converted to Proforma Invoice (${inv?.number ?? "new"})!`);
      qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
      qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to convert to proforma invoice"));
    } finally {
      setConvertingProformaId(null);
    }
  };

  if (view === "editor") {
    return (
      <QuotationEditor
        existing={editingRow as unknown as Record<string, unknown> | undefined}
        onBack={() => { setView("list"); setEditingRow(undefined); }}
        onSaved={() => { setView("list"); setEditingRow(undefined); }}
      />
    );
  }

  const filtered = (quotations ?? []).filter(
    (q) => statusFilter === "ALL" || q.status === statusFilter
  );

  return (
    <div className="p-6 space-y-5 animated-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold font-heading">Quotations</h1>
          <p className="text-sm text-muted-foreground mt-0.5">{pluralize(browserFilter ? quotations.length : quotationTotal, "quotation")}</p>
        </div>
        <Button
          onClick={() => { setEditingRow(undefined); setView("editor"); }}
          className="gap-2"
        >
          <Plus className="h-4 w-4" /> New Quotation
        </Button>
      </div>

      <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v ?? "ALL")}>
        <SelectTrigger aria-label="Status" className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL">All Statuses</SelectItem>
          {Object.entries(STATUS_CONFIG).map(([k, v]) => (
            <SelectItem key={k} value={k}>{v.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}
        </div>
      ) : isError ? (
        <div className="text-center py-16">
          <p className="font-medium text-destructive">Could not load quotations</p>
          <p className="text-sm mt-1 text-muted-foreground">Check your connection or your access to quotations, then reload.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <FileText className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No quotations yet</p>
          <p className="text-sm mt-1">Click "New Quotation" to create your first one</p>
        </div>
      ) : (
        <div className="rounded-xl border border-border overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Quotation #</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Client</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Date</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Valid Until</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Status</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Amount</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(browserFilter ? paginate(filtered, page) : filtered).map((q) => {
                const sc = STATUS_CONFIG[q.status ?? "DRAFT"] ?? STATUS_CONFIG.DRAFT;
                
                return (
                  <tr
                    key={q.id}
                    className="hover:bg-muted/20 transition-colors cursor-pointer"
                    {...clickableRow(() => { setEditingRow(q); setView("editor"); })}
                  >
                    <td className="px-4 py-3 font-medium font-mono text-xs">{q.number ?? "—"}</td>
                    <td className="px-4 py-3">{q.clientName ?? "—"}</td>
                    <td className="px-4 py-3 text-muted-foreground text-xs">
                      {formatDateOnly(q.quotationDate ?? q.createdAt, "dd MMM yy")}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground text-xs">
                      {formatDateOnly(q.validUntil, "dd MMM yy")}
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      {q.convertedInvoiceId ? (
                        <Badge variant="secondary" className={cn("text-xs", sc.className)}>{sc.label} · Invoiced</Badge>
                      ) : (
                      <Select
                        value={q.status ?? "DRAFT"}
                        onValueChange={(v) => {
                          if (v && v !== q.status && !updateMutation.isPending) updateMutation.mutate({ id: q.id, data: { status: v } });
                        }}
                      >
                        <SelectTrigger aria-label="Quotation status" className="h-7 text-xs w-32 border-0 bg-transparent p-0 shadow-none focus:ring-0">
                          <Badge variant="secondary" className={cn("text-xs cursor-pointer", sc.className)}>
                            {sc.label}
                          </Badge>
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                            <SelectItem key={k} value={k} className="text-xs">{v.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold">
                      {formatINR(q.total, { currency: q.currency })}
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-1 justify-end">
                        {q.status === "APPROVED" && !q.convertedInvoiceId && can(user, "invoices.create") && (
                          <>
                            <Button
                              size="sm" variant="outline" className="h-7 text-xs gap-1 border-purple-300 text-purple-700 hover:bg-purple-50 dark:border-purple-700 dark:text-purple-300 dark:hover:bg-purple-950/30"
                              onClick={() => convertToProforma(q.id)}
                              disabled={convertingProformaId === q.id}
                            >
                              <ArrowRight className="h-3 w-3" /> Proforma (PI)
                            </Button>
                            <Button
                              size="sm" variant="outline" className="h-7 text-xs gap-1"
                              onClick={() => convertMutation.mutate({ id: q.id })}
                              disabled={convertMutation.isPending}
                            >
                              <ArrowRight className="h-3 w-3" /> Tax Invoice
                            </Button>
                          </>
                        )}
                        <Button aria-label="Download PDF"
                          size="icon" variant="ghost" className="h-7 w-7"
                          title="Download PDF"
                          onClick={async () => {
                            try {
                              const company = await ensureCompanySettings(qc);
                              if (!openPrintWindow(
                                buildQuotationHtml({ ...q, quotationDate: q.quotationDate ?? q.createdAt } as unknown as QuotationData, company),
                                `Quotation-${q.number ?? "draft"}`
                              )) toast.error("Popup blocked. Please allow popups for this site.");
                            } catch (err) {
                              toast.error(errorMessage(err, "Could not load the company details for printing"));
                            }
                          }}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                        {!q.convertedInvoiceId && <Button
                          size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive"
                          title="Delete quotation" aria-label="Delete quotation"
                          disabled={deleteMutation.isPending}
                          onClick={async () => { if (await confirmAction({ title: `Delete quotation ${q.number ?? ""}?`, description: "This deletes the quotation.", confirmLabel: "Delete" })) deleteMutation.mutate({ id: q.id }); }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        page={page}
        total={browserFilter ? filtered.length : quotationTotal}
        onPageChange={setPage}
        noun="quotations"
        busy={isPageChanging}
      />
    </div>
  );
}
