import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, Eye, Loader2, Plus, Receipt, ShoppingCart } from "lucide-react";
import type { PurchaseOrder } from "@workspace/api-client-react";
import { formatINR } from "@/lib/money";
import { cn, formatDateOnly } from "@/lib/utils";
import { Pagination } from "@/components/common/pagination";
import { usePageState } from "@/hooks/use-paged-list";
import { paginate } from "@/lib/paging";
import { PoStatusSelect } from "./po-status-select";
import { COUNTED_STATUSES, STATUS_CONFIG, canLogReceipt, isItcClaimable } from "./po-common";

export function PoListView({
  orders,
  isLoading,
  isError,
  statusFilter,
  downloadingId,
  statusPending,
  onStatusFilter,
  onNew,
  onOpen,
  onStatus,
  onLogReceipt,
  onDownload,
}: {
  orders: PurchaseOrder[];
  isLoading: boolean;
  isError: boolean;
  statusFilter: string;
  downloadingId: string | null;
  statusPending: boolean;
  onStatusFilter: (v: string) => void;
  onNew: () => void;
  onOpen: (po: PurchaseOrder) => void;
  onStatus: (po: PurchaseOrder, status: string) => void;
  onLogReceipt: (po: PurchaseOrder) => void;
  onDownload: (po: PurchaseOrder) => void;
}) {
  // KPI cards count real purchases only: DRAFT and CANCELLED orders are left out, and ITC only counts RECEIVED, ITC-eligible orders.
  const countedOrders = orders.filter((o) => COUNTED_STATUSES.has(o.status ?? "DRAFT"));
  const totalPurchases = countedOrders.reduce((acc, o) => acc + (Number(o.total) || 0), 0);
  const totalTaxPaid = countedOrders.reduce((acc, o) => acc + (Number(o.taxAmount) || 0), 0);
  const eligibleItcTotal = countedOrders.filter(isItcClaimable).reduce((acc, o) => acc + (Number(o.taxAmount) || 0), 0);
  const receiptsLoggedCount = orders.filter((o) => Boolean(o.receiptNumber)).length;
  const filtered = orders.filter((po) => statusFilter === "ALL" || po.status === statusFilter);
  const [page, setPage] = usePageState(statusFilter);

  return (
    <div className="p-6 space-y-5 animated-fade-in">
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
            <ShoppingCart className="h-6 w-6 text-primary" />
            Purchase Orders & GST Receipts Ledger
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Log vendor purchases, incoming bills, and claim GST Input Tax Credit (ITC).
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Select value={statusFilter} onValueChange={(v) => onStatusFilter(v ?? "ALL")}>
            <SelectTrigger aria-label="Status" className="w-36"><SelectValue placeholder="Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Status</SelectItem>
              {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                <SelectItem key={k} value={k}>{v.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={onNew} className="gap-2 btn-micro-anim">
            <Plus className="h-4 w-4" /> New PO
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Total PO Purchases</p>
            <p className="text-xl font-bold font-mono mt-1">{formatINR(totalPurchases)}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{countedOrders.length} of {orders.length} purchase orders counted (excludes draft and cancelled)</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Input GST Paid</p>
            <p className="text-xl font-bold font-mono mt-1 text-slate-700 dark:text-slate-300">{formatINR(totalTaxPaid)}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Total GST paid to vendors</p>
          </CardContent>
        </Card>
        <Card className="border-l-4 border-l-emerald-500">
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Eligible ITC Claim</p>
            <p className="text-xl font-bold font-mono mt-1 text-emerald-700 dark:text-emerald-400">{formatINR(eligibleItcTotal)}</p>
            <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-0.5">Received orders marked ITC-eligible</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">Receipts Logged</p>
            <p className="text-xl font-bold font-mono mt-1 text-primary">{receiptsLoggedCount} / {orders.length}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Official bills on record</p>
          </CardContent>
        </Card>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}
        </div>
      ) : isError ? (
        <div className="text-center py-16 bg-muted/20 border border-dashed rounded-xl p-8">
          <p className="font-medium text-destructive">Could not load purchase orders</p>
          <p className="text-sm mt-1 text-muted-foreground">Check your connection or your access to purchase orders, then reload.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-muted/20 border border-dashed rounded-xl p-8">
          <ShoppingCart className="h-12 w-12 mx-auto mb-3 opacity-20" />
          <p className="font-medium text-foreground">No purchase orders yet</p>
          <p className="text-sm mt-1">Create your first purchase order or log incoming vendor receipts.</p>
        </div>
      ) : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>PO Number</TableHead>
                <TableHead>Vendor / Client</TableHead>
                <TableHead>Receipt & Bill</TableHead>
                <TableHead>Order Date</TableHead>
                <TableHead className="text-right">Total (₹)</TableHead>
                <TableHead className="text-right">GST (ITC)</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginate(filtered, page).map((po) => {
                const hasReceipt = Boolean(po.receiptNumber);
                const itcClaim = isItcClaimable(po);
                return (
                  <TableRow key={po.id} className="cursor-pointer hover:bg-muted/30" onClick={() => onOpen(po)}>
                    <TableCell className="font-semibold text-primary">{po.number}</TableCell>
                    <TableCell>
                      <p className="font-medium">{po.clientName ?? po.vendorNameSnapshot ?? "—"}</p>
                      {po.vendorGstin && <p className="text-xs text-muted-foreground">GSTIN: {po.vendorGstin}</p>}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      {hasReceipt ? (
                        <div>
                          <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
                            {po.receiptNumber}
                          </Badge>
                          {po.receiptDate && <span className="block text-xs text-muted-foreground">{formatDateOnly(po.receiptDate, "dd MMM yyyy")}</span>}
                        </div>
                      ) : canLogReceipt(po) ? (
                        <Button size="sm" variant="ghost" className="link-hit h-6 text-xs text-amber-700 dark:text-amber-400 hover:text-amber-700 p-0" onClick={() => onLogReceipt(po)}>
                          + Log Receipt
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDateOnly(po.orderDate, "dd MMM yyyy")}</TableCell>
                    <TableCell className="text-right font-medium font-mono">{formatINR(po.total)}</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      <span className={cn(itcClaim ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-muted-foreground")}>
                        {formatINR(po.taxAmount)}
                      </span>
                      {itcClaim && <span className="block text-xs text-emerald-700 dark:text-emerald-400">ITC Claimable</span>}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <PoStatusSelect status={po.status} disabled={statusPending} onChange={(v) => onStatus(po, v)} />
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()} className="text-right">
                      <div className="flex items-center gap-1 justify-end">
                        {canLogReceipt(po) && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-slate-600 dark:text-slate-300 hover:text-foreground" title="Log Vendor Bill & Receipt" aria-label="Log vendor bill and receipt" onClick={() => onLogReceipt(po)}>
                            <Receipt className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" className="h-7 w-7" title="Download PDF" aria-label="Download PDF" disabled={downloadingId === po.id} onClick={() => onDownload(po)}>
                          {downloadingId === po.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                        </Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7" title="View Details" aria-label="View details" onClick={() => onOpen(po)}>
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
      <Pagination page={page} total={filtered.length} onPageChange={setPage} noun="purchase orders" />
    </div>
  );
}
