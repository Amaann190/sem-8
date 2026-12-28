import { useConfirm } from "@/components/common/confirm-dialog";
import { formatINR, isValidGstin } from "@/lib/money";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Plus, Receipt, CheckCircle2, XCircle, Wallet, Trash2 } from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";

const CATEGORY_MAP: Record<string, { label: string; icon: string }> = {
  TRAVEL:               { label: "Traveling & Conveyance", icon: "✈️" },
  FOOD_MEALS:           { label: "Food & Meals",           icon: "🍽️" },
  SHOOT_LOGISTICS:      { label: "Shoot Logistics & Props", icon: "🎬" },
  EQUIPMENT_RENTAL:     { label: "Equipment Rental",       icon: "📷" },
  SOFTWARE_LICENSES:    { label: "Software & SaaS",        icon: "💻" },
  OFFICE_SUPPLIES:      { label: "Office & Stationary",    icon: "📦" },
  CLIENT_ENTERTAINMENT: { label: "Client Entertainment",   icon: "🤝" },
  MARKETING_ADS:        { label: "Marketing & Ads",        icon: "📢" },
  OTHER:                { label: "Other Expense",          icon: "📄" },
};

const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  SUBMITTED:  { label: "Pending Approval", className: "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-400" },
  APPROVED:   { label: "Approved",         className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400" },
  REIMBURSED: { label: "Reimbursed",       className: "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-400" },
  REJECTED:   { label: "Rejected",         className: "bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-400" },
};

interface ExpenseRow {
  id: string;
  userId?: string | null;
  employeeName?: string | null;
  category: string;
  description: string;
  spendDate?: string | null;
  vendorName?: string | null;
  vendorGstin?: string | null;
  amount: number | string;
  taxAmount?: number | string | null;
  itcEligible?: boolean | null;
  reimbursable?: boolean | null;
  receiptReference?: string | null;
  status: string;
}

interface ExpenseSummary {
  totalExpenses?: number;
  approvedExpenses?: number;
  pendingExpenses?: number;
  totalItcClaimable?: number;
  count?: number;
}

export default function ExpensesPage() {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const { user } = useAuth();
  // Approve / reject / reimburse / delete need expenses.manage on the server; finance, invoices and expenses modules grant it.
  const canManage = can(user, "expenses.manage");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Form state
  const [category, setCategory] = useState("TRAVEL");
  const [description, setDescription] = useState("");
  const [spendDate, setSpendDate] = useState(todayIST);
  const [amount, setAmount] = useState("");
  const [taxPercent, setTaxPercent] = useState("18");
  const [vendorName, setVendorName] = useState("");
  const [vendorGstin, setVendorGstin] = useState("");
  const [itcEligible, setItcEligible] = useState(true);
  const [reimbursable, setReimbursable] = useState(true);
  const [receiptReference, setReceiptReference] = useState("");
  const [notes, setNotes] = useState("");

  const { data: expenses, isLoading, isError } = useQuery({
    queryKey: ["expenses", statusFilter, categoryFilter],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (statusFilter !== "ALL") params.append("status", statusFilter);
      if (categoryFilter !== "ALL") params.append("category", categoryFilter);
      return apiJson<ExpenseRow[]>(`/api/expenses?${params.toString()}`, { signal });
    },
  });

  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ["expenses-summary"],
    queryFn: ({ signal }) => apiJson<ExpenseSummary>("/api/expenses/summary", { signal }),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["expenses"] });
    qc.invalidateQueries({ queryKey: ["expenses-summary"] });
    qc.invalidateQueries({ queryKey: ["gst-summary"] });
  };

  const resetForm = () => {
    setCategory("TRAVEL");
    setDescription("");
    setSpendDate(todayIST());
    setAmount("");
    setTaxPercent("18");
    setVendorName("");
    setVendorGstin("");
    setItcEligible(true);
    setReimbursable(true);
    setReceiptReference("");
    setNotes("");
  };

  const amountNum = Number(amount);
  const amountInvalid = amount !== "" && !(amountNum > 0);
  const gstinInvalid = !isValidGstin(vendorGstin);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!description.trim() || !amount) {
      toast.error("Please fill in description and amount");
      return;
    }
    if (!(amountNum > 0)) {
      toast.error("Amount must be more than 0");
      return;
    }
    if (gstinInvalid) {
      toast.error("Vendor GSTIN must be a valid 15-character GSTIN, or leave it empty");
      return;
    }
    setSubmitting(true);
    try {
      await apiJson("/api/expenses", {
        method: "POST",
        body: {
          category,
          description: description.trim(),
          spendDate,
          amount: amountNum,
          taxPercent: Number(taxPercent),
          vendorName,
          vendorGstin: vendorGstin.trim().toUpperCase(),
          itcEligible,
          reimbursable,
          receiptReference,
          notes,
        },
      });
      toast.success("Expense logged successfully!");
      setDialogOpen(false);
      resetForm();
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to submit expense"));
    } finally {
      setSubmitting(false);
    }
  };

  /** One write on one expense: checked response, server message on failure, success toast only after success. */
  const runAction = async (id: string, request: () => Promise<unknown>, success: string, failure: string): Promise<boolean> => {
    if (busyId) return false;
    setBusyId(id);
    try {
      await request();
      toast.success(success);
      refresh();
      return true;
    } catch (err) {
      toast.error(errorMessage(err, failure));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const approveExpense = (id: string) =>
    runAction(id, () => apiJson(`/api/expenses/${encodeURIComponent(id)}/approve`, { method: "PATCH" }), "Expense approved for accounting & ITC claim", "Approval failed");

  const reimburseExpense = (id: string) =>
    runAction(id, () => apiJson(`/api/expenses/${encodeURIComponent(id)}/reimburse`, { method: "PATCH" }), "Expense marked as reimbursed to employee", "Reimbursement update failed");

  const rejectExpense = async () => {
    if (!rejectId) return;
    if (!rejectionReason.trim()) {
      toast.error("Enter a reason for the rejection");
      return;
    }
    const ok = await runAction(
      rejectId,
      () => apiJson(`/api/expenses/${encodeURIComponent(rejectId)}/reject`, { method: "PATCH", body: { rejectionReason: rejectionReason.trim() } }),
      "Expense marked as rejected",
      "Rejection update failed",
    );
    if (ok) {
      setRejectId(null);
      setRejectionReason("");
    }
  };

  const deleteExpense = async (id: string) => {
    if (!(await confirmAction({ title: "Delete this expense?", description: "The expense record will be removed.", confirmLabel: "Delete" }))) return;
    await runAction(id, () => apiJson(`/api/expenses/${encodeURIComponent(id)}`, { method: "DELETE" }), "Expense deleted", "Delete failed");
  };

  // Tax breakdown preview
  const numAmt = Number(amount) || 0;
  const numPct = Number(taxPercent) || 0;
  const estTax = numPct > 0 ? Number(((numAmt * numPct) / (100 + numPct)).toFixed(2)) : 0;
  const estBase = Number((numAmt - estTax).toFixed(2));

  return (
    <div className="p-6 space-y-6 animated-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
            <Wallet className="h-6 w-6 text-primary" /> Employee Expense & Travel Tracker
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Log all agency spends: travel, shoot logistics, food, equipment, with GST Input Credit (ITC) tracking.
          </p>
        </div>
        <Button onClick={() => setDialogOpen(true)} className="gap-2 shadow-sm">
          <Plus className="h-4 w-4" /> Log Expense
        </Button>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {summaryLoading ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)
        ) : (
          <>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground uppercase tracking-wide">Total Expenses</p>
                <p className="text-xl font-bold font-mono mt-1">{formatINR((summary?.totalExpenses ?? 0))}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{summary?.count ?? 0} total claims</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground uppercase tracking-wide">Approved Spends</p>
                <p className="text-xl font-bold font-mono mt-1 text-emerald-700 dark:text-emerald-400">{formatINR((summary?.approvedExpenses ?? 0))}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Ready for payroll / audit</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground uppercase tracking-wide">Pending Approval</p>
                <p className="text-xl font-bold font-mono mt-1 text-amber-700 dark:text-amber-400">{formatINR((summary?.pendingExpenses ?? 0))}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Awaiting manager review</p>
              </CardContent>
            </Card>
            <Card className="border-l-4 border-l-primary">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground uppercase tracking-wide">Eligible GST ITC</p>
                <p className="text-xl font-bold font-mono mt-1 text-primary">{formatINR((summary?.totalItcClaimable ?? 0))}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Input Tax Credit claimable</p>
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger aria-label="Status Filter" className="w-44"><SelectValue placeholder="Status Filter" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Statuses</SelectItem>
            <SelectItem value="SUBMITTED">Pending Approval</SelectItem>
            <SelectItem value="APPROVED">Approved</SelectItem>
            <SelectItem value="REIMBURSED">Reimbursed</SelectItem>
            <SelectItem value="REJECTED">Rejected</SelectItem>
          </SelectContent>
        </Select>

        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger aria-label="Category Filter" className="w-56"><SelectValue placeholder="Category Filter" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Categories</SelectItem>
            {Object.entries(CATEGORY_MAP).map(([key, val]) => (
              <SelectItem key={key} value={key}>{val.icon} {val.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : isError ? (
        <div className="text-center py-16 bg-muted/20 border border-dashed rounded-xl p-8">
          <p className="font-medium text-destructive">Could not load expenses</p>
          <p className="text-sm mt-1 text-muted-foreground">Check your connection or your access to expenses, then try again.</p>
        </div>
      ) : !expenses || expenses.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-muted/20 border border-dashed rounded-xl p-8">
          <Receipt className="h-12 w-12 mx-auto mb-3 opacity-30 text-primary" />
          <p className="font-medium text-foreground">No expenses recorded yet</p>
          <p className="text-sm mt-1">Log travel tickets, meals, shoot equipment rentals, or client entertainment to keep accountant books clean.</p>
          <Button onClick={() => setDialogOpen(true)} className="mt-4 gap-2" size="sm">
            <Plus className="h-4 w-4" /> Log First Expense
          </Button>
        </div>
      ) : (
        <div className="rounded-xl border border-border overflow-hidden bg-card shadow-xs">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border">
              <tr>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Date</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Employee</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Category</th>
                <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Description / Vendor</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Total Amount</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">GST (ITC)</th>
                <th className="text-center px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Status</th>
                <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {expenses.map((exp) => {
                const cat = CATEGORY_MAP[exp.category] || { label: exp.category, icon: "📄" };
                const st = STATUS_CONFIG[exp.status] || STATUS_CONFIG.SUBMITTED;
                return (
                  <tr key={exp.id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-3 font-mono text-xs text-muted-foreground whitespace-nowrap">
                      {formatDateOnly(exp.spendDate, "dd MMM yy")}
                    </td>
                    <td className="px-4 py-3 font-medium whitespace-nowrap">
                      {exp.employeeName || "Employee"}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="text-xs bg-muted px-2 py-1 rounded-md font-medium">
                        {cat.icon} {cat.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <p className="font-medium text-foreground line-clamp-1">{exp.description}</p>
                      {exp.vendorName && (
                        <p className="text-xs text-muted-foreground truncate">
                          Vendor: {exp.vendorName} {exp.vendorGstin ? `(${exp.vendorGstin})` : ""}
                        </p>
                      )}
                      {exp.receiptReference && (
                        <p className="text-xs text-primary truncate mt-0.5">
                          Receipt: {exp.receiptReference}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-foreground whitespace-nowrap">
                      {formatINR(Number(exp.amount))}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs whitespace-nowrap">
                      <span className={cn(exp.itcEligible ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-muted-foreground")}>
                        {formatINR(Number(exp.taxAmount))}
                      </span>
                      {exp.itcEligible && <span className="block text-xs text-emerald-700 dark:text-emerald-400">ITC Claimable</span>}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <Badge variant="outline" className={cn("text-xs border-0 font-medium", st.className)}>
                        {st.label}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        {canManage && exp.status === "SUBMITTED" && (
                          <>
                            {exp.userId !== user?.id && <Button size="sm" variant="ghost" className="h-7 text-xs text-emerald-700 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-50 gap-1"
                              disabled={busyId === exp.id} onClick={() => approveExpense(exp.id)}>
                              <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                            </Button>}
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-rose-700 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50 gap-1"
                              disabled={busyId === exp.id} onClick={() => { setRejectId(exp.id); setRejectionReason(""); }}>
                              <XCircle className="h-3.5 w-3.5" /> Reject
                            </Button>
                          </>
                        )}
                        {canManage && exp.status === "APPROVED" && exp.reimbursable !== false && exp.userId !== user?.id && (
                          <Button size="sm" variant="outline" className="h-7 text-xs text-blue-600 hover:text-blue-700 gap-1"
                            disabled={busyId === exp.id} onClick={() => reimburseExpense(exp.id)}>
                            <Wallet className="h-3.5 w-3.5" /> Mark Reimbursed
                          </Button>
                        )}
                        {canManage && exp.status !== "REIMBURSED" && !(exp as { billedInvoiceId?: string | null }).billedInvoiceId && (
                          <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive"
                            title="Delete expense" aria-label="Delete expense"
                            disabled={busyId === exp.id}
                            onClick={() => deleteExpense(exp.id)}>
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

      {/* Log Expense Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-primary" /> Log Agency / Employee Expense
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-4 mt-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Category *</Label>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(CATEGORY_MAP).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v.icon} {v.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Spend Date *</Label>
                <Input aria-label="Spend Date" type="date" value={spendDate} onChange={e => setSpendDate(e.target.value)} required />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Description *</Label>
              <Input aria-label="Description"
                placeholder="e.g. Flight tickets to Mumbai for client shoot, Uber conveyance, lunch with client"
                value={description}
                onChange={e => setDescription(e.target.value)}
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Total Amount (₹ incl. GST) *</Label>
                <Input aria-label="Total Amount (₹ incl. GST)"
                  type="number"
                  step="0.01"
                  min="1"
                  placeholder="e.g. 4500"
                  value={amount}
                  aria-invalid={amountInvalid}
                  onChange={e => setAmount(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label>GST Rate (%)</Label>
                <Select value={taxPercent} onValueChange={setTaxPercent}>
                  <SelectTrigger aria-label="GST Rate (%)"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">0% (Nil / Exempt)</SelectItem>
                    <SelectItem value="5">5% (Transport / Food)</SelectItem>
                    <SelectItem value="12">12% (Hotel & Services)</SelectItem>
                    <SelectItem value="18">18% (Standard GST / Shoot Equipment / Tech)</SelectItem>
                    <SelectItem value="28">28% (Luxury / Vehicles)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {numAmt > 0 && numPct > 0 && (
              <div className="p-3 bg-muted/40 rounded-lg text-xs space-y-1 border border-border">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Estimated Base / Taxable Amount:</span>
                  <span className="font-mono font-medium">{formatINR(estBase)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Estimated GST Input Tax Credit (ITC):</span>
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">{formatINR(estTax)}</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Vendor Name</Label>
                <Input aria-label="Vendor Name" placeholder="e.g. IndiGo Airlines, Taj Catering, Camera Rentals" value={vendorName} onChange={e => setVendorName(e.target.value)} />
              </div>

              <div className="space-y-1.5">
                <Label>Vendor GSTIN</Label>
                <Input aria-label="Vendor GSTIN" placeholder="15-character GSTIN" value={vendorGstin} aria-invalid={gstinInvalid} className="font-mono" onChange={e => setVendorGstin(e.target.value)} />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Receipt Ref / Invoice Number / Bill URL</Label>
              <Input aria-label="Receipt Ref / Invoice Number / Bill URL" placeholder="e.g. REC-9843 or Google Drive Link" value={receiptReference} onChange={e => setReceiptReference(e.target.value)} />
            </div>

            <div className="flex flex-col gap-2 pt-1">
              {canManage && <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={itcEligible} onCheckedChange={(c) => setItcEligible(Boolean(c))} />
                <span>Eligible for GST Input Tax Credit (ITC)</span>
              </label>}
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox checked={reimbursable} onCheckedChange={(c) => setReimbursable(Boolean(c))} />
                <span>Reimbursable to employee (paid out of pocket)</span>
              </label>
            </div>

            <div className="space-y-1.5">
              <Label>Internal Notes</Label>
              <Textarea aria-label="Internal Notes" rows={2} placeholder="Any additional context for accountant..." value={notes} onChange={e => setNotes(e.target.value)} />
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={submitting}>{submitting ? "Submitting..." : "Submit Expense"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reject Dialog */}
      <Dialog open={Boolean(rejectId)} onOpenChange={(open) => { if (!open) setRejectId(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reject Expense Claim</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            <Label>Reason for rejection *</Label>
            <Input aria-label="Reason for rejection"
              placeholder="e.g. Missing valid GST receipt, exceeds budget limit"
              value={rejectionReason}
              aria-invalid={rejectionReason !== "" && !rejectionReason.trim()}
              onChange={e => setRejectionReason(e.target.value)}
            />
          </div>
          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setRejectId(null)}>Cancel</Button>
            <Button variant="destructive" onClick={rejectExpense} disabled={!!busyId}>Confirm Rejection</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

