import { useForm, useFieldArray, Controller } from "react-hook-form";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Client, PurchaseOrder, PurchaseOrderInput } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { computeTotals, formatINR, isValidGstin, resolveInterState, toNumber } from "@/lib/money";
import { todayIST } from "@/lib/ist";
import { COMPANY_GSTIN_WARNING, type CompanySettings } from "@/hooks/use-company-settings";
import { BLANK_LINE, GST_RATES, STATUS_CONFIG, statusOptions, type LineItem, type POFormData, type PoVendor } from "./po-common";

function emptyForm(): POFormData {
  return { status: "DRAFT", orderDate: todayIST(), lineItems: [{ ...BLANK_LINE }] };
}

function formFromPo(po: PurchaseOrder): POFormData {
  const items = (po.lineItems as unknown as LineItem[] | null) ?? [];
  return {
    number: po.number ?? "",
    status: po.status ?? "DRAFT",
    clientId: po.clientId ?? "",
    vendorId: po.vendorId ?? "",
    orderDate: po.orderDate ?? "",
    deliveryDate: po.deliveryDate ?? "",
    vendorGstin: po.vendorGstin ?? "",
    billingAddress: po.billingAddress ?? "",
    shippingAddress: po.shippingAddress ?? "",
    notes: po.notes ?? "",
    termsAndConditions: po.termsAndConditions ?? "",
    lineItems: items.length > 0 ? items : [{ ...BLANK_LINE }],
  };
}

/** Create / edit form of a purchase order. `onSubmit` receives the request body (totals are computed by the server). */
export function PoFormView({
  editing,
  clients,
  vendors,
  initialVendorId,
  company,
  saving,
  onCancel,
  onSubmit,
}: {
  editing: PurchaseOrder | null;
  clients: Client[];
  vendors: PoVendor[];
  /** Preselected when the order was started from a vendor's card. */
  initialVendorId?: string;
  company: CompanySettings;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (body: PurchaseOrderInput) => void;
}) {
  const { register, handleSubmit, control, watch, setValue } = useForm<POFormData>({
    defaultValues: editing ? formFromPo(editing) : { ...emptyForm(), vendorId: initialVendorId ?? "" },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "lineItems" });
  const watchedItems = watch("lineItems") ?? [];
  const watchedClientId = watch("clientId");
  const watchedVendorGstin = watch("vendorGstin") ?? "";
  const watchedVendorId = watch("vendorId");
  const vendor = vendors.find((v) => v.id === watchedVendorId);
  const formVendor = vendor ?? clients.find((c) => c.id === watchedClientId);
  const interState = resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    // As on the server: a typed GSTIN decides, else the chosen party's state or GSTIN.
    supplyState: watchedVendorGstin ? undefined : formVendor?.state,
    supplyGstin: watchedVendorGstin || formVendor?.gstin,
  });
  const totals = computeTotals({ lines: watchedItems, interState });
  const gstinInvalid = !isValidGstin(watchedVendorGstin);
  const editStatus = editing?.status ?? "DRAFT";

  const submit = (data: POFormData) => {
    if (saving) return;
    const problems: string[] = [];
    (data.lineItems ?? []).forEach((l, i) => {
      if (!String(l.description ?? "").trim()) problems.push(`Line ${i + 1}: enter a description.`);
      if (!(toNumber(l.qty, NaN) > 0)) problems.push(`Line ${i + 1}: quantity must be more than 0.`);
      if (!(toNumber(l.unitPrice, NaN) >= 0)) problems.push(`Line ${i + 1}: rate cannot be negative.`);
      const tax = toNumber(l.taxPercent, NaN);
      if (!(tax >= 0 && tax <= 100)) problems.push(`Line ${i + 1}: tax must be between 0 and 100.`);
    });
    if (!isValidGstin(data.vendorGstin ?? "")) problems.push("Vendor GSTIN must be a valid 15-character GSTIN.");
    if (problems.length > 0) {
      toast.error(problems[0], { description: problems.length > 1 ? `${problems.length - 1} more to fix.` : undefined });
      return;
    }
    // Totals are not sent: the server computes subtotal, tax and total from the items.
    // The company GSTIN comes from Settings > Company, and an unchanged received status is not re-sent (the server refuses it).
    const { companyGstin: _companyGstin, status, ...rest } = data;
    const body: PurchaseOrderInput = {
      ...rest,
      ...(editing && status === editStatus && (status === "RECEIVED" || status === "PARTIALLY_RECEIVED") ? {} : { status }),
      vendorGstin: data.vendorGstin?.trim().toUpperCase() || null,
      orderDate: data.orderDate || undefined,
      deliveryDate: data.deliveryDate || undefined,
      lineItems: (data.lineItems ?? []).map((l) => ({
        description: l.description.trim(),
        hsnSac: l.hsnSac || undefined,
        qty: toNumber(l.qty, 1),
        unitPrice: toNumber(l.unitPrice),
        taxPercent: toNumber(l.taxPercent), // 0 stays 0
      })),
      clientId: data.clientId || null,
      vendorId: data.vendorId || null,
      // The name shown on the order: the chosen vendor's, cleared when the vendor is taken off.
      ...(vendor ? { vendorNameSnapshot: vendor.name } : editing?.vendorId && !data.vendorId ? { vendorNameSnapshot: null } : {}),
    };
    onSubmit(body);
  };

  return (
    <div className="p-6 animated-fade-in">
      <div className="flex items-center gap-3 mb-6">
        <Button variant="ghost" size="sm" onClick={onCancel}>← Back</Button>
        <h1 className="text-xl font-bold font-heading">{editing ? "Edit" : "New"} Purchase Order</h1>
      </div>

      <form onSubmit={handleSubmit(submit)} className="space-y-6 max-w-4xl mx-auto">
        <WriteWithAI
          context="purchase-order"
          onFill={(fields) => {
            if (typeof fields.notes === "string" && fields.notes) setValue("notes", fields.notes, { shouldDirty: true });
            if (typeof fields.termsAndConditions === "string" && fields.termsAndConditions) setValue("termsAndConditions", fields.termsAndConditions, { shouldDirty: true });
            if (Array.isArray(fields.lineItems) && fields.lineItems.length > 0) {
              setValue("lineItems", (fields.lineItems as Array<Record<string, unknown>>).map((l) => ({
                description: String(l.description ?? ""),
                hsnSac: String(l.hsnSac ?? ""),
                qty: toNumber(l.qty, 1),
                unitPrice: toNumber(l.unitPrice),
                taxPercent: toNumber(l.taxPercent, 18),
              })), { shouldDirty: true });
            }
          }}
        />
        <Card><CardContent className="p-5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
          <div className="space-y-1.5">
            <Label>PO Number</Label>
            <Input aria-label="PO Number" {...register("number")} placeholder="Auto-generated" />
          </div>
          <div className="space-y-1.5">
            <Label>Status</Label>
            <Controller control={control} name="status" render={({ field }) => (
              <Select value={field.value ?? "DRAFT"} onValueChange={field.onChange}>
                <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {statusOptions(editStatus).map((k) => (
                    <SelectItem key={k} value={k} disabled={k !== field.value && (k === "RECEIVED" || k === "PARTIALLY_RECEIVED")}>{STATUS_CONFIG[k]?.label ?? k}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )} />
            <p className="text-xs text-muted-foreground">Received is set by logging the vendor receipt.</p>
          </div>
          <div className="space-y-1.5">
            <Label>Order Date</Label>
            <Input aria-label="Order Date" {...register("orderDate")} type="date" />
          </div>
          <div className="space-y-1.5">
            <Label>Delivery Date</Label>
            <Input aria-label="Delivery Date" {...register("deliveryDate")} type="date" />
          </div>
        </CardContent></Card>

        <Card><CardContent className="p-5 space-y-4">
          <p className="text-sm font-semibold text-foreground">Vendor / Client</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Client / Vendor</Label>
              <Select
                value={watchedVendorId ? `v:${watchedVendorId}` : watchedClientId ? `c:${watchedClientId}` : ""}
                onValueChange={(value: string) => {
                  const [kind, id] = [value.slice(0, 1), value.slice(2)];
                  setValue("vendorId", kind === "v" ? id : "");
                  setValue("clientId", kind === "c" ? id : "");
                  // The GSTIN belongs to the party, so it is replaced with the new one's.
                  setValue("vendorGstin", (kind === "v" ? vendors.find((v) => v.id === id) : clients.find((c) => c.id === id))?.gstin ?? "");
                }}
              >
                <SelectTrigger aria-label="Client / Vendor"><SelectValue placeholder="Select client or vendor" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="">No client or vendor</SelectItem>
                  {vendors.map((v) => (
                    <SelectItem key={v.id} value={`v:${v.id}`}>{v.name} (vendor)</SelectItem>
                  ))}
                  {clients.map((c) => (
                    <SelectItem key={c.id} value={`c:${c.id}`}>{c.companyName}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Company GSTIN (from Settings &gt; Company)</Label>
              <div className="h-9 rounded-md border border-input bg-muted/40 px-3 flex items-center text-sm font-mono">
                {company.gstin || <span className="text-destructive font-sans text-xs font-semibold">{COMPANY_GSTIN_WARNING}</span>}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Vendor GSTIN</Label>
              <Input aria-label="Vendor GSTIN" {...register("vendorGstin")} placeholder="Vendor GSTIN" className="font-mono" aria-invalid={gstinInvalid} />
              {gstinInvalid && <p className="text-xs text-destructive">Enter a valid 15-character GSTIN, or leave it empty.</p>}
            </div>
            <div className="space-y-1.5">
              <Label>Billing Address</Label>
              <Input aria-label="Billing Address" {...register("billingAddress")} placeholder="Billing address" />
            </div>
          </div>
        </CardContent></Card>

        <Card><CardContent className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Line Items</p>
            <Button type="button" variant="outline" size="sm" onClick={() => append({ ...BLANK_LINE })}>
              <Plus className="h-3.5 w-3.5 mr-1.5" /> Add Item
            </Button>
          </div>
          <div className="space-y-3">
            {fields.map((field, idx) => (
              <div key={field.id} className="grid grid-cols-12 gap-2 items-center p-3 rounded-lg bg-muted/30 border border-border">
                <div className="col-span-4">
                  <Input aria-label="Description" {...register(`lineItems.${idx}.description`)} placeholder="Description" className="h-8 text-sm" required />
                </div>
                <div className="sm:col-span-2">
                  <Input aria-label="HSN/SAC" {...register(`lineItems.${idx}.hsnSac`)} placeholder="HSN/SAC" className="h-8 text-sm" />
                </div>
                <div className="col-span-1">
                  <Input aria-label="Qty" {...register(`lineItems.${idx}.qty`, { valueAsNumber: true })} type="number" min={0} step="any" placeholder="Qty" className="h-8 text-sm" />
                </div>
                <div className="sm:col-span-2">
                  <Input aria-label="Rate" {...register(`lineItems.${idx}.unitPrice`, { valueAsNumber: true })} type="number" min={0} step="0.01" placeholder="Rate" className="h-8 text-sm" />
                </div>
                <div className="sm:col-span-2">
                  <Controller control={control} name={`lineItems.${idx}.taxPercent`} render={({ field }) => (
                    <Select value={String(field.value ?? 18)} onValueChange={(v) => field.onChange(Number(v))}>
                      <SelectTrigger aria-label="Tax percent" className="h-8 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {GST_RATES.map((r) => <SelectItem key={r} value={String(r)}>{r}% GST</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )} />
                </div>
                <div className="col-span-1 flex justify-end">
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-destructive" aria-label="Remove item" onClick={() => remove(idx)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="text-right text-sm space-y-1 pt-3 border-t border-border">
            <p>Subtotal: <span className="font-medium ml-2">{formatINR(totals.subtotal)}</span></p>
            <p>{interState ? "IGST" : "CGST + SGST"}: <span className="font-medium ml-2">{formatINR(totals.tax)}</span></p>
            <p className="text-base font-bold">Total: {formatINR(totals.total)}</p>
          </div>
        </CardContent></Card>

        <Card><CardContent className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea aria-label="Notes" {...register("notes")} rows={3} placeholder="Additional notes..." />
          </div>
          <div className="space-y-1.5">
            <Label>Terms & Conditions</Label>
            <Textarea aria-label="Terms & Conditions" {...register("termsAndConditions")} rows={3} placeholder="Terms and conditions..." />
          </div>
        </CardContent></Card>

        <div className="flex gap-3 justify-end pb-6">
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : editing ? "Save Changes" : "Create Purchase Order"}
          </Button>
        </div>
      </form>
    </div>
  );
}
