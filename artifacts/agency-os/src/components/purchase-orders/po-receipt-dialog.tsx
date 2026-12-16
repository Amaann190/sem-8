import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Receipt } from "lucide-react";
import { toast } from "sonner";
import type { PurchaseOrder } from "@workspace/api-client-react";
import { formatINR, isValidGstin } from "@/lib/money";
import { todayIST } from "@/lib/ist";

export interface ReceiptValues {
  receiptNumber: string;
  receiptDate: string;
  receiptUrl: string;
  vendorGstin: string;
  paymentMode: string;
  itcEligible: boolean;
}

/** Log the vendor's bill for a purchase order. `onSubmit` must throw to keep the dialog open. */
export function PoReceiptDialog({
  po,
  onClose,
  onSubmit,
}: {
  po: PurchaseOrder | null;
  onClose: () => void;
  onSubmit: (po: PurchaseOrder, values: ReceiptValues) => Promise<void>;
}) {
  const [receiptNumber, setReceiptNumber] = useState("");
  const [receiptDate, setReceiptDate] = useState(todayIST);
  const [receiptUrl, setReceiptUrl] = useState("");
  const [vendorGstin, setVendorGstin] = useState("");
  const [paymentMode, setPaymentMode] = useState("BANK_TRANSFER");
  const [itcEligible, setItcEligible] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!po) return;
    setReceiptNumber(po.receiptNumber || "");
    setReceiptDate(po.receiptDate || todayIST());
    setReceiptUrl(po.receiptUrl || "");
    setVendorGstin(po.vendorGstin || "");
    setPaymentMode(po.paymentMode || "BANK_TRANSFER");
    // ITC is claimed only when you say so here (the server default is "not eligible").
    setItcEligible(String(po.itcEligible) === "true" || (!po.receiptNumber && !!po.vendorGstin));
  }, [po]);

  const gstinInvalid = !isValidGstin(vendorGstin);
  const numberMissing = !receiptNumber.trim();

  const submit = async () => {
    if (!po || saving) return;
    if (numberMissing) {
      toast.error("Enter the vendor receipt / invoice number");
      return;
    }
    if (gstinInvalid) {
      toast.error("Vendor GSTIN must be a valid 15-character GSTIN");
      return;
    }
    if (itcEligible && !vendorGstin.trim()) {
      toast.error("ITC needs the vendor's GSTIN: enter it, or untick the ITC box");
      return;
    }
    setSaving(true);
    try {
      await onSubmit(po, {
        receiptNumber: receiptNumber.trim(),
        receiptDate,
        receiptUrl: receiptUrl.trim(),
        vendorGstin: vendorGstin.trim().toUpperCase(),
        paymentMode,
        itcEligible,
      });
      onClose();
    } catch {
      // the caller toasts the server message; the dialog stays open
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!po} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-primary" /> Log Vendor Bill & Receipt: {po?.number}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div className="p-3 bg-muted rounded-lg text-xs space-y-1">
            <p><span className="text-muted-foreground">PO Total:</span> <span className="font-mono font-bold">{formatINR(po?.total)}</span></p>
            <p><span className="text-muted-foreground">PO GST Paid:</span> <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">{formatINR(po?.taxAmount)}</span></p>
          </div>

          <div className="space-y-1.5">
            <Label>Vendor Receipt / Invoice Number *</Label>
            <Input aria-label="Vendor Receipt / Invoice Number"
              placeholder="e.g. BILL-9824 or REC-2026-01"
              value={receiptNumber}
              onChange={(e) => setReceiptNumber(e.target.value)}
              aria-invalid={numberMissing && receiptNumber !== ""}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Receipt Date</Label>
              <Input aria-label="Receipt Date" type="date" value={receiptDate} max={todayIST()} onChange={(e) => setReceiptDate(e.target.value)} />
            </div>

            <div className="space-y-1.5">
              <Label>Payment Mode</Label>
              <Select value={paymentMode} onValueChange={setPaymentMode}>
                <SelectTrigger aria-label="Payment Mode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="BANK_TRANSFER">Bank Transfer / NEFT</SelectItem>
                  <SelectItem value="UPI">UPI</SelectItem>
                  <SelectItem value="CREDIT_CARD">Credit Card</SelectItem>
                  <SelectItem value="CHEQUE">Cheque</SelectItem>
                  <SelectItem value="CASH">Cash</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Vendor GSTIN</Label>
            <Input aria-label="Vendor GSTIN"
              placeholder="15-character GSTIN"
              value={vendorGstin}
              className="font-mono"
              aria-invalid={gstinInvalid}
              onChange={(e) => setVendorGstin(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>Receipt Document / Bill URL</Label>
            <Input aria-label="Receipt Document / Bill URL" placeholder="e.g. https://drive.google.com/... or file attachment" value={receiptUrl} onChange={(e) => setReceiptUrl(e.target.value)} />
          </div>

          <div className="pt-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={itcEligible} onCheckedChange={(c) => setItcEligible(Boolean(c))} />
              <span>Eligible for GST Input Tax Credit (ITC)</span>
            </label>
          </div>
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>{saving ? "Saving..." : "Save Receipt & Claim ITC"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
