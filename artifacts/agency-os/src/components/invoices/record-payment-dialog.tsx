import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatINR } from "@/lib/money";
import { formatDateOnly } from "@/lib/utils";
import type { Invoice } from "@workspace/api-client-react";

export interface PaymentFormValues {
  paymentStatus: string;
  delayedDays: number;
  paymentNotes: string;
}

/** Record the payment status / delay of an issued invoice. `onSubmit` must throw to keep the dialog open. */
export function RecordPaymentDialog({
  invoice,
  onClose,
  onSubmit,
}: {
  invoice: Invoice | null;
  onClose: () => void;
  onSubmit: (invoice: Invoice, values: PaymentFormValues) => Promise<void>;
}) {
  const [paymentStatus, setPaymentStatus] = useState("PAID");
  const [delayedDays, setDelayedDays] = useState(0);
  const [paymentNotes, setPaymentNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!invoice) return;
    setPaymentStatus(invoice.paymentStatus || "PAID");
    setDelayedDays(Number(invoice.delayedDays) || 0);
    setPaymentNotes(invoice.paymentNotes || "");
  }, [invoice]);

  const submit = async () => {
    if (!invoice || saving) return;
    setSaving(true);
    try {
      await onSubmit(invoice, { paymentStatus, delayedDays: Math.max(0, Number(delayedDays) || 0), paymentNotes });
      onClose();
    } catch {
      // the caller toasts the server message; the dialog stays open
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!invoice} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Record Payment: {invoice?.number}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div className="p-3 bg-muted rounded-lg text-xs space-y-1">
            <p><span className="text-muted-foreground">Client:</span> <span className="font-semibold">{invoice?.clientName}</span></p>
            <p><span className="text-muted-foreground">Total Due:</span> <span className="font-mono font-bold">{formatINR(invoice?.total, { currency: invoice?.currency ?? undefined })}</span></p>
            <p><span className="text-muted-foreground">Due Date:</span> <span>{invoice?.dueDate ? formatDateOnly(invoice.dueDate) : "Not set"}</span></p>
          </div>

          <div className="space-y-1.5">
            <Label>Payment Status *</Label>
            <Select value={paymentStatus} onValueChange={setPaymentStatus}>
              <SelectTrigger aria-label="Payment Status"><SelectValue /></SelectTrigger>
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
            <Input aria-label="Payment Delay (Days past Due Date)"
              type="number"
              min="0"
              placeholder="0"
              value={delayedDays}
              aria-invalid={delayedDays < 0}
              onChange={(e) => setDelayedDays(Math.max(0, parseInt(e.target.value, 10) || 0))}
            />
            <p className="text-xs text-muted-foreground">
              If the client delayed payment past due date, enter delay days to update their payment behavior flags automatically.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label>Payment Notes / Transaction ID</Label>
            <Textarea aria-label="Payment Notes / Transaction ID"
              rows={2}
              placeholder="e.g. Received via NEFT ref #AX9824, promised remaining balance next Monday"
              value={paymentNotes}
              onChange={(e) => setPaymentNotes(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "Saving..." : "Save Payment Record"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
