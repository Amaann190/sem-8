import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/components/common/confirm-dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";
import { formatINR, round2, toNumber } from "@/lib/money";
import { formatDateOnly } from "@/lib/utils";
import type { Invoice } from "@workspace/api-client-react";

const METHODS: Record<string, string> = {
  BANK_TRANSFER: "Bank transfer", UPI: "UPI", CASH: "Cash", CARD: "Card", CHEQUE: "Cheque", OTHER: "Other",
};

interface Payment {
  id: string;
  amount: number | string;
  tdsAmount?: number | string | null;
  paymentMethod?: string | null;
  referenceNumber?: string | null;
  paymentDate?: string | null;
}
interface PaymentsResponse { payments: Payment[]; totalPaid: number; remaining: number; invoiceTotal: number }

/** Payments of an issued invoice (record, list, reverse) and its payment-delay details. */
export function RecordPaymentDialog({
  invoice,
  canEdit,
  canReverse,
  onClose,
  onChanged,
}: {
  invoice: Invoice | null;
  canEdit: boolean;
  canReverse: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  // null = not typed: the amount follows the balance left after TDS.
  const [amount, setAmount] = useState<string | null>(null);
  const [tds, setTds] = useState("");
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [date, setDate] = useState(todayIST);
  const [reference, setReference] = useState("");
  const [delayedDays, setDelayedDays] = useState(0);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const id = invoice?.id;
  const url = `/api/invoices/${encodeURIComponent(id ?? "")}`;
  const { data, isError, refetch } = useQuery({
    queryKey: ["invoice-payments", id],
    enabled: !!id,
    queryFn: ({ signal }) => apiJson<PaymentsResponse>(`${url}/payments`, { signal }),
  });

  useEffect(() => {
    if (!invoice) return;
    setAmount(null);
    setTds("");
    setMethod("BANK_TRANSFER");
    setDate(todayIST());
    setReference("");
    setDelayedDays(Number(invoice.delayedDays) || 0);
    setNotes(invoice.paymentNotes || "");
  }, [invoice]);

  const money = (value: unknown) => formatINR(value, { currency: invoice?.currency ?? undefined });
  const remaining = data?.remaining ?? 0;
  const amountValue = amount ?? String(Math.max(0, round2(remaining - toNumber(tds))));

  /** One write: the list and the invoice are re-read either way, so a retry never works from a stale balance. */
  const run = async (request: () => Promise<unknown>, success: string, failure: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await request();
      toast.success(success);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, failure));
      return false;
    } finally {
      await qc.invalidateQueries({ queryKey: ["invoice-payments", id] });
      onChanged();
      setBusy(false);
    }
  };

  const record = async () => {
    const paid = toNumber(amountValue, NaN);
    if (!(paid > 0)) { toast.error("Enter the amount received"); return; }
    if (!(toNumber(tds) >= 0)) { toast.error("TDS cannot be negative"); return; }
    if (round2(paid + toNumber(tds)) > remaining) { toast.error(`Amount with TDS is more than the balance of ${money(remaining)}`); return; }
    if (!date || date > todayIST()) { toast.error("Choose a payment date that is not in the future"); return; }
    const ok = await run(
      () => apiJson(`${url}/payments`, {
        method: "POST",
        body: { amount: paid, tdsAmount: toNumber(tds), paymentMethod: method, paymentDate: date, referenceNumber: reference.trim() || undefined },
      }),
      "Payment recorded",
      "Failed to record the payment",
    );
    if (ok) { setAmount(null); setTds(""); setReference(""); }
  };

  const reverse = async (payment: Payment) => {
    if (!(await confirmAction({
      title: `Reverse the payment of ${money(payment.amount)}?`,
      description: "The payment is removed from this invoice and its balance goes up again.",
      confirmLabel: "Reverse payment",
    }))) return;
    await run(() => apiJson(`${url}/payments/${encodeURIComponent(payment.id)}`, { method: "DELETE" }), "Payment reversed", "Failed to reverse the payment");
  };

  const saveDelay = () => {
    // A label never stands in for money: it follows the recorded payments, and a paid invoice keeps its own.
    const paymentStatus = remaining <= 0 ? undefined : delayedDays > 0 ? "DELAYED_PAYMENT" : (data?.totalPaid ?? 0) > 0 ? "PARTIALLY_PAID" : "PENDING";
    return run(
      () => apiJson(`${url}/payment`, { method: "PATCH", body: { paymentStatus, delayedDays, paymentNotes: notes } }),
      "Delay details saved",
      "Failed to save the delay details",
    );
  };

  return (
    <Dialog open={!!invoice} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Record Payment: {invoice?.number}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div className="p-3 bg-muted rounded-lg text-xs space-y-1">
            <p><span className="text-muted-foreground">Client:</span> <span className="font-semibold">{invoice?.clientName}</span></p>
            <p><span className="text-muted-foreground">Invoice total:</span> <span className="font-mono font-bold">{money(invoice?.total)}</span></p>
            <p><span className="text-muted-foreground">Balance due:</span> <span className="font-mono font-bold">{data ? money(remaining) : "…"}</span></p>
            <p><span className="text-muted-foreground">Due date:</span> <span>{invoice?.dueDate ? formatDateOnly(invoice.dueDate) : "Not set"}</span></p>
          </div>

          {isError && (
            <p role="alert" className="text-xs text-destructive">
              Could not load the payments. <button type="button" className="underline" onClick={() => refetch()}>Retry</button>
            </p>
          )}

          {data && data.payments.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border text-xs">
              {data.payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <span className="font-mono font-semibold">{money(p.amount)}</span>
                    {toNumber(p.tdsAmount) > 0 && <span className="text-muted-foreground"> + TDS {money(p.tdsAmount)}</span>}
                    <span className="block text-muted-foreground">
                      {p.paymentDate ? new Date(p.paymentDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "No date"}
                      {" · "}{METHODS[p.paymentMethod ?? ""] ?? p.paymentMethod}
                      {p.referenceNumber ? ` · ${p.referenceNumber}` : ""}
                    </span>
                  </span>
                  {canReverse && <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-rose-700 dark:text-rose-400" disabled={busy} onClick={() => reverse(p)}>
                    Reverse
                  </Button>}
                </li>
              ))}
            </ul>
          )}

          {canEdit && data && remaining > 0 && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Amount received *</Label>
                  <Input aria-label="Amount received" type="number" min="0" step="0.01" value={amountValue} onChange={(e) => setAmount(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>TDS deducted</Label>
                  <Input aria-label="TDS deducted" type="number" min="0" step="0.01" placeholder="0" value={tds} onChange={(e) => setTds(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>Payment date *</Label>
                  <Input aria-label="Payment date" type="date" max={todayIST()} value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>Method</Label>
                  <Select value={method} onValueChange={setMethod}>
                    <SelectTrigger aria-label="Payment method"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Object.entries(METHODS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Transaction ID / reference</Label>
                <Input aria-label="Transaction ID or reference" value={reference} onChange={(e) => setReference(e.target.value)} />
              </div>
              <Button type="button" className="w-full" disabled={busy} onClick={record}>{busy ? "Saving..." : "Record payment"}</Button>
            </div>
          )}

          {canEdit && <details className="rounded-lg border border-border px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">Payment delay and notes</summary>
            <div className="space-y-3 pt-3">
              <div className="space-y-1.5">
                <Label>Payment delay (days past due date)</Label>
                <Input aria-label="Payment delay (days past due date)" type="number" min="0" value={delayedDays}
                  onChange={(e) => setDelayedDays(Math.max(0, parseInt(e.target.value, 10) || 0))} />
              </div>
              <div className="space-y-1.5">
                <Label>Payment notes</Label>
                <Textarea aria-label="Payment notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
              <Button type="button" variant="outline" size="sm" disabled={busy || !data} onClick={saveDelay}>Save delay details</Button>
            </div>
          </details>}
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
