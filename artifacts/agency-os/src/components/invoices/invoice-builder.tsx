import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/App";
import { canManageModule } from "@/lib/permissions";
import { useForm, useFieldArray, Controller } from "react-hook-form";
import { useListClients, getListInvoicesQueryKey, getGetFinancialSummaryQueryKey, getListClientsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Plus, Trash2, Receipt, ArrowLeft, UploadCloud, ImageIcon, X as XIcon,
  IndianRupee, Building2, User, FileText, Banknote, Download, Sheet, Sparkles,
} from "lucide-react";
import { openPrintWindow, buildInvoiceHtml, type InvoiceData } from "@/lib/pdf-print";
import { exportInvoiceToExcel, exportInvoiceToCsv, exportInvoiceToPdf } from "@/lib/invoice-excel-export";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import {
  sym, amountToWords, authHeaders, LineItem, BuilderForm,
} from "./invoice-helpers";

const BKEY = "agencyos_biz_details";

function loadBiz(): Partial<BuilderForm> {
  try { return JSON.parse(localStorage.getItem(BKEY) ?? "{}"); } catch { return {}; }
}

function saveBiz(data: BuilderForm) {
  const keys: (keyof BuilderForm)[] = [
    "businessName", "businessPhone", "businessGstin", "businessAddress",
    "businessCity", "businessPostalCode", "businessState", "businessEmail", "businessPan",
    "bankName", "bankAccount", "bankIfsc", "bankAccountName",
  ];
  const save: Partial<BuilderForm> = {};
  keys.forEach(k => { (save as Record<string, unknown>)[k] = data[k]; });
  localStorage.setItem(BKEY, JSON.stringify(save));
}

export function InvoiceBuilder({ onBack, editData }: { onBack: () => void; editData?: Record<string, unknown> | null }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const canViewClients = canManageModule(user, "clients") || canManageModule(user, "invoices") || canManageModule(user, "finance");
  const canCreateClients = canManageModule(user, "clients") || user?.systemRole === "SUPER_ADMIN";
  const { data: clients } = useListClients(undefined, {
    query: { enabled: canViewClients } as any,
  });
  const logoRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [showNewClient, setShowNewClient] = useState(false);
  const [creatingClient, setCreatingClient] = useState(false);
  const [newClient, setNewClient] = useState({
    companyName: "",
    gstin: "",
    billingAddress: "",
    city: "",
    state: "Maharashtra",
    postalCode: "",
    phone: "",
    email: "",
    panNumber: "",
  });
  const [invoiceType, setInvoiceType] = useState<"TAX_INVOICE" | "PROFORMA">(
    ((editData?.invoiceType as string) === "PROFORMA" ? "PROFORMA" : "TAX_INVOICE")
  );

  const biz = loadBiz();
  const defaults: BuilderForm = {
    invoiceNumber: "", invoiceDate: new Date().toISOString().split("T")[0], dueDate: "",
    currency: "INR", gstType: "CGST_SGST",
    logoUrl: (editData?.logoUrl as string) ?? biz.logoUrl ?? "",
    businessName: (editData?.businessName as string) ?? biz.businessName ?? "AGENCY OS",
    businessPhone: (editData?.businessPhone as string) ?? biz.businessPhone ?? "+1 000 000 0000",
    businessGstin: (editData?.companyGstin as string) ?? biz.businessGstin ?? "00XXXXX0000X0Z0",
    businessAddress: (editData?.businessAddress as string) ?? biz.businessAddress ?? "123 Agency Street, Business District",
    businessCity: (editData?.businessCity as string) ?? biz.businessCity ?? "City",
    businessPostalCode: (editData?.businessPostalCode as string) ?? biz.businessPostalCode ?? "000000",
    businessState: (editData?.businessState as string) ?? biz.businessState ?? "Maharashtra",
    businessEmail: (editData?.businessEmail as string) ?? biz.businessEmail ?? "billing@AGENCYOS.com",
    businessPan: (editData?.businessPan as string) ?? biz.businessPan ?? "",
    clientId: (editData?.clientId as string) ?? "",
    clientPhone: (editData?.clientPhone as string) ?? "",
    clientGstin: (editData?.clientGstin as string) ?? "",
    clientAddress: (editData?.billingAddress as string) ?? "",
    clientCity: (editData?.clientCity as string) ?? "",
    clientPostalCode: (editData?.clientPostalCode as string) ?? "",
    clientState: (editData?.clientState as string) ?? "",
    clientEmail: (editData?.clientEmail as string) ?? "",
    clientPan: (editData?.clientPan as string) ?? "",
    lineItems: (editData?.lineItems as LineItem[]) ?? [{ description: "", hsnSac: "", taxPercent: 18, qty: 1, unitPrice: 0 }],
    discount: (editData?.discount as number) ?? 0,
    discountType: (editData?.discountType as string) ?? "FIXED",
    termsAndConditions: (editData?.termsAndConditions as string) ?? "",
    notes: (editData?.notes as string) ?? "",
    bankName: (editData?.bankDetails as Record<string, string>)?.bankName ?? biz.bankName ?? "Your Bank Name",
    bankAccount: (editData?.bankDetails as Record<string, string>)?.accountNumber ?? biz.bankAccount ?? "00000000000000",
    bankIfsc: (editData?.bankDetails as Record<string, string>)?.ifsc ?? biz.bankIfsc ?? "BANK0000000",
    bankAccountName: (editData?.bankDetails as Record<string, string>)?.accountName ?? biz.bankAccountName ?? "AGENCY OS",
    signatureUrl: (editData?.signatureUrl as string) ?? "",
    ...(!editData && {
      invoiceNumber: "",
      currency: (editData as any)?.currency ?? "INR",
      gstType: (editData as any)?.gstType ?? "CGST_SGST",
    }),
  };
  if (editData) {
    defaults.invoiceNumber = (editData.number as string) ?? "";
    defaults.currency = (editData.currency as string) ?? "INR";
    defaults.gstType = (editData.gstType as string) ?? "CGST_SGST";
    defaults.invoiceDate = (editData.invoiceDate as string) ?? defaults.invoiceDate;
    defaults.dueDate = (editData.dueDate as string) ?? "";
  }

  const { register, control, watch, setValue, handleSubmit } = useForm<BuilderForm>({ defaultValues: defaults });
  const { fields, append, remove } = useFieldArray({ control, name: "lineItems" });
  const watched = watch();

  // Auto-fetch next sequential invoice number for new invoices
  useEffect(() => {
    if (editData) return;
    let isCancelled = false;
    async function fetchNextNumber() {
      try {
        const res = await fetch(`/api/invoices/next-number?type=${invoiceType}`, {
          headers: authHeaders(),
        });
        if (res.ok && !isCancelled) {
          const data = await res.json();
          if (data.nextNumber) {
            setValue("invoiceNumber", data.nextNumber);
          }
        }
      } catch (err) {
        console.error("Failed to fetch next invoice number", err);
      }
    }
    fetchNextNumber();
    return () => { isCancelled = true; };
  }, [editData, invoiceType, setValue]);

  const lines = watched.lineItems ?? [];
  const subtotal = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitPrice) || 0), 0);
  const totalTax = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitPrice) || 0) * (Number(l.taxPercent) || 0) / 100, 0);
  const discountAmt = watched.discountType === "PERCENT"
    ? subtotal * (Number(watched.discount) || 0) / 100
    : Number(watched.discount) || 0;
  const grandTotal = subtotal + totalTax - discountAmt;
  const isIGST = watched.gstType === "IGST";
  const s = sym(watched.currency ?? "INR");

  async function uploadFile(file: File, setUploading: (v: boolean) => void, field: "logoUrl" | "signatureUrl") {
    setUploading(true);
    try {
      const fd = new FormData(); fd.append("file", file);
      const res = await fetch("/api/uploads", { method: "POST", headers: authHeaders(), body: fd });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setValue(field, data.url);
      toast.success("Uploaded!");
    } catch { toast.error("Upload failed"); }
    finally { setUploading(false); }
  }

  async function onSubmit(data: BuilderForm) {
    setSaving(true);
    saveBiz(data);
    const lineItems = data.lineItems.map(l => ({
      description: l.description, hsnSac: l.hsnSac || undefined,
      qty: Number(l.qty), unitPrice: Number(l.unitPrice), taxPercent: Number(l.taxPercent),
    }));
    const payload = {
      number: data.invoiceNumber || undefined,
      invoiceType,
      clientId: data.clientId || undefined,
      invoiceDate: data.invoiceDate, dueDate: data.dueDate || undefined,
      currency: data.currency, gstType: data.gstType,
      logoUrl: data.logoUrl || undefined,
      businessName: data.businessName || undefined,
      businessPhone: data.businessPhone || undefined, companyGstin: data.businessGstin || undefined,
      businessAddress: data.businessAddress || undefined, businessCity: data.businessCity || undefined,
      businessPostalCode: data.businessPostalCode || undefined, businessState: data.businessState || undefined,
      businessEmail: data.businessEmail || undefined, businessPan: data.businessPan || undefined,
      clientGstin: data.clientGstin || undefined, clientPhone: data.clientPhone || undefined,
      clientEmail: data.clientEmail || undefined, clientPan: data.clientPan || undefined,
      billingAddress: data.clientAddress || undefined, clientCity: data.clientCity || undefined,
      clientPostalCode: data.clientPostalCode || undefined, clientState: data.clientState || undefined,
      subtotal, taxAmount: totalTax, discount: discountAmt, discountType: data.discountType, total: grandTotal,
      lineItems,
      notes: data.notes || undefined, termsAndConditions: data.termsAndConditions || undefined,
      signatureUrl: data.signatureUrl || undefined,
      bankDetails: (data.bankName || data.bankAccount)
        ? { bankName: data.bankName, accountNumber: data.bankAccount, ifsc: data.bankIfsc, accountName: data.bankAccountName }
        : undefined,
    };
    try {
      const url = editData ? `/api/invoices/${(editData as Record<string, string>).id}` : "/api/invoices";
      const method = editData ? "PATCH" : "POST";
      const res = await fetch(url, { method, headers: authHeaders(true), body: JSON.stringify(payload) });
      if (!res.ok) throw new Error();
      toast.success(editData ? "Invoice updated!" : "Invoice created & client profile updated!");
      qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      onBack();
    } catch { toast.error("Failed to save invoice"); }
    finally { setSaving(false); }
  }

  const SectionHead = ({ icon, title }: { icon: React.ReactNode; title: string }) => (
    <div className="flex items-center gap-2 mb-4 pb-2 border-b border-border">
      <span className="text-primary">{icon}</span>
      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">{title}</h3>
    </div>
  );

  return (
    <div className="min-h-screen bg-muted/30">
      <div className="sticky top-0 z-20 bg-background border-b border-border px-6 py-3 flex items-center justify-between shadow-xs">
        <button onClick={onBack} className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="h-4 w-4" /> Back to Invoices
        </button>
        <h1 className="font-bold font-heading text-base">{editData ? "Edit Invoice" : "New Invoice"}</h1>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-emerald-700 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            onClick={() => {
              const activeClient: any = (clients ?? []).find(c => c.id === watched.clientId);
              exportInvoiceToExcel({
                ...watched,
                number: watched.invoiceNumber || (editData as any)?.number || undefined,
                clientName: activeClient?.companyName || (watched as any).clientName,
                billingAddress: watched.clientAddress || activeClient?.billingAddress,
                clientCity: watched.clientCity || activeClient?.city,
                clientState: watched.clientState || activeClient?.state,
                clientPostalCode: watched.clientPostalCode || activeClient?.postalCode,
                clientGstin: watched.clientGstin || activeClient?.gstin,
                placeOfSupply: watched.clientState || activeClient?.state || "Maharashtra",
                invoiceType,
                subtotal,
                taxAmount: totalTax,
                total: grandTotal,
              });
              toast.success("Downloaded Excel Invoice (.xlsx)!");
            }}
          >
            <Sheet className="h-3.5 w-3.5 text-emerald-600" /> Excel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-blue-700 dark:text-blue-400 border-blue-500/30 hover:bg-blue-50 dark:hover:bg-blue-950/30"
            onClick={() => {
              const activeClient: any = (clients ?? []).find(c => c.id === watched.clientId);
              exportInvoiceToCsv({
                ...watched,
                number: watched.invoiceNumber || (editData as any)?.number || undefined,
                clientName: activeClient?.companyName || (watched as any).clientName,
                subtotal,
                taxAmount: totalTax,
                total: grandTotal,
              });
              toast.success("Downloaded CSV Invoice (.csv)!");
            }}
          >
            <Download className="h-3.5 w-3.5 text-blue-600" /> CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-indigo-700 dark:text-indigo-400 border-indigo-500/30 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
            title="Download Master Invoice PDF"
            onClick={async () => {
              const activeClient: any = (clients ?? []).find(c => c.id === watched.clientId);
              const fullData: any = {
                ...watched,
                number: watched.invoiceNumber || (editData as any)?.number || "0003",
                clientName: activeClient?.companyName || (watched as any).clientName,
                billingAddress: watched.clientAddress || activeClient?.billingAddress,
                clientCity: watched.clientCity || activeClient?.city,
                clientState: watched.clientState || activeClient?.state,
                clientPostalCode: watched.clientPostalCode || activeClient?.postalCode,
                clientGstin: watched.clientGstin || activeClient?.gstin,
                placeOfSupply: watched.clientState || activeClient?.state || "Maharashtra",
                invoiceType,
                subtotal,
                taxAmount: totalTax,
                total: grandTotal,
              };
              try {
                toast.info("Generating PDF Invoice...");
                await exportInvoiceToPdf(fullData);
                toast.success("Downloaded Master Invoice PDF (.pdf)!");
              } catch (err: any) {
                toast.error(err?.message || "Failed to download PDF invoice");
              }
            }}
          >
            <Download className="h-3.5 w-3.5" /> PDF
          </Button>
          <Button variant="outline" size="sm" onClick={handleSubmit(async (d) => { (d as any).status = "DRAFT"; await onSubmit(d as BuilderForm); })} disabled={saving}>
            Save Draft
          </Button>
          <Button size="sm" onClick={handleSubmit(onSubmit)} disabled={saving} className="gap-1.5">
            <FileText className="h-3.5 w-3.5" /> {saving ? "Saving…" : editData ? "Update Invoice" : "Create Invoice"}
          </Button>
        </div>
      </div>

      <div className="max-w-4xl mx-auto p-6 space-y-5">
        <WriteWithAI
          context="invoice"
          onFill={(fields) => {
            if (fields.currency) setValue("currency", fields.currency, { shouldDirty: true });
            if (fields.notes) setValue("notes", fields.notes, { shouldDirty: true });
            if (fields.termsAndConditions) setValue("termsAndConditions", fields.termsAndConditions, { shouldDirty: true });
            if (Array.isArray(fields.lineItems) && fields.lineItems.length > 0) {
              setValue("lineItems", fields.lineItems, { shouldDirty: true });
            }
          }}
        />

        {/* Invoice Info */}
        <Card>
          <CardContent className="p-5">
            <SectionHead icon={<Receipt className="h-4 w-4" />} title="Invoice Details" />
            
            <div className="mb-4 p-3 bg-muted/40 rounded-xl border border-border flex items-center justify-between gap-3 flex-wrap">
              <div>
                <Label className="text-xs font-semibold">Document Type *</Label>
                <p className="text-xs text-muted-foreground">Select whether this is an official Tax Invoice or an advance Proforma Invoice (PI)</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={invoiceType === "TAX_INVOICE" ? "default" : "outline"}
                  onClick={() => setInvoiceType("TAX_INVOICE")}
                  className="text-xs"
                >
                  Tax Invoice
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={invoiceType === "PROFORMA" ? "default" : "outline"}
                  onClick={() => setInvoiceType("PROFORMA")}
                  className="text-xs bg-purple-600 hover:bg-purple-700 text-white"
                >
                  Proforma Invoice (PI)
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Invoice No *</Label>
                <Input {...register("invoiceNumber")} placeholder="0003 (auto if blank)" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Invoice Date *</Label>
                <Input {...register("invoiceDate")} type="date" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Due Date</Label>
                <Input {...register("dueDate")} type="date" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4 mt-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Currency</Label>
                <Controller control={control} name="currency" render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INR">INR — ₹ Indian Rupee</SelectItem>
                      <SelectItem value="USD">USD — $ US Dollar</SelectItem>
                      <SelectItem value="EUR">EUR — € Euro</SelectItem>
                      <SelectItem value="GBP">GBP — £ British Pound</SelectItem>
                    </SelectContent>
                  </Select>
                )} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">GST Type</Label>
                <Controller control={control} name="gstType" render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CGST_SGST">CGST + SGST (Intra-State)</SelectItem>
                      <SelectItem value="IGST">IGST (Inter-State)</SelectItem>
                    </SelectContent>
                  </Select>
                )} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Fixed Issuer Details: AGENCY OS (Master Template Format) */}
        <Card className="border-primary/20 bg-linear-to-r from-primary/5 via-card to-background">
          <CardContent className="p-5">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center font-bold text-lg shadow-xs">
                  BB
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-bold text-base tracking-tight text-foreground">AGENCY OS</h2>
                    <span className="text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-semibold px-2 py-0.5 rounded-full border border-emerald-500/20">
                      Master Template • MSME Registered
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    WEBSITE | SOCIAL MEDIA | MARKETING • Digital Marketing Agency
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    123 Agency Street, Business District, Maharashtra, 000000
                  </p>
                </div>
              </div>
              <div className="text-right text-xs space-y-1">
                <div className="font-mono font-semibold text-primary">GSTIN: 00XXXXX0000X0Z0</div>
                <div className="text-muted-foreground">SUPPORT@AGENCYOS.LOCAL • +1 000 000 0000</div>
                <div className="text-muted-foreground font-mono text-[11px]">Your Bank A/C: 00000000000000 • IFSC: BANK0000000</div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Client Details */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="text-primary"><User className="h-4 w-4" /></span>
                <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Client Selection & Billing Details</h3>
              </div>
              <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-500/20">
                ✨ Saved client details auto-load & auto-persist
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5 sm:col-span-2">
                {canViewClients ? (
                  <>
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold">Select Client *</Label>
                      {canCreateClients && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-primary hover:text-primary"
                          onClick={() => setShowNewClient((v) => !v)}
                        >
                          <Plus className="h-3 w-3 mr-1" />
                          {showNewClient ? "Close" : "Add New Client"}
                        </Button>
                      )}
                    </div>
                    {showNewClient && (
                      <div className="p-3.5 rounded-lg border border-primary/30 bg-primary/5 space-y-2.5 my-2">
                        <div className="text-xs font-semibold text-primary">Quick Add Client (Auto-fills & Saves to Directory)</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <Input
                            placeholder="Company / Client Name *"
                            value={newClient.companyName}
                            onChange={(e) => setNewClient((p) => ({ ...p, companyName: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="Client GSTIN (e.g. 27AHQPB7460C1ZE)"
                            value={newClient.gstin}
                            onChange={(e) => setNewClient((p) => ({ ...p, gstin: e.target.value }))}
                            className="text-xs h-8 font-mono"
                          />
                          <Input
                            placeholder="Billing Address"
                            value={newClient.billingAddress}
                            onChange={(e) => setNewClient((p) => ({ ...p, billingAddress: e.target.value }))}
                            className="text-xs h-8 sm:col-span-2"
                          />
                          <Input
                            placeholder="City"
                            value={newClient.city}
                            onChange={(e) => setNewClient((p) => ({ ...p, city: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="State (e.g. Maharashtra)"
                            value={newClient.state}
                            onChange={(e) => setNewClient((p) => ({ ...p, state: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="PIN Code"
                            value={newClient.postalCode}
                            onChange={(e) => setNewClient((p) => ({ ...p, postalCode: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="Phone"
                            value={newClient.phone}
                            onChange={(e) => setNewClient((p) => ({ ...p, phone: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="Email"
                            value={newClient.email}
                            onChange={(e) => setNewClient((p) => ({ ...p, email: e.target.value }))}
                            className="text-xs h-8"
                          />
                          <Input
                            placeholder="PAN (Optional)"
                            value={newClient.panNumber}
                            onChange={(e) => setNewClient((p) => ({ ...p, panNumber: e.target.value }))}
                            className="text-xs h-8 font-mono"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowNewClient(false)}>
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-7 text-xs"
                            disabled={creatingClient || !newClient.companyName.trim()}
                            onClick={async () => {
                              setCreatingClient(true);
                              try {
                                const res = await fetch("/api/clients", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", ...authHeaders() },
                                  body: JSON.stringify({
                                    ...newClient,
                                    companyName: newClient.companyName.trim(),
                                    status: "ACTIVE",
                                    category: "ONE_TIME",
                                  }),
                                });
                                if (!res.ok) {
                                  const err = await res.json().catch(() => ({}));
                                  throw new Error(err.error || "Failed to add client");
                                }
                                const created = await res.json();
                                await qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
                                setValue("clientId", created.id);
                                setValue("clientPhone", created.phone || "");
                                setValue("clientEmail", created.email || "");
                                setValue("clientGstin", created.gstin || "");
                                setValue("clientAddress", created.billingAddress || "");
                                setValue("clientCity", created.city || "");
                                setValue("clientState", created.state || "Maharashtra");
                                setValue("clientPostalCode", created.postalCode || "");
                                setValue("clientPan", created.panNumber || "");
                                const cState = (created.state || "").trim().toLowerCase();
                                const cGstin = (created.gstin || "").trim();
                                const isInterstate = (!cState.includes("maharashtra") && !cState.includes("mh") && !cGstin.startsWith("27") && (cState.length > 0 || cGstin.length >= 2));
                                setValue("gstType", isInterstate ? "IGST" : "CGST_SGST");
                                setShowNewClient(false);
                                setNewClient({ companyName: "", gstin: "", billingAddress: "", city: "", state: "Maharashtra", postalCode: "", phone: "", email: "", panNumber: "" });
                                toast.success(`✨ Client "${created.companyName}" saved & auto-filled!`);
                              } catch (err: any) {
                                toast.error(err?.message || "Failed to create client");
                              } finally {
                                setCreatingClient(false);
                              }
                            }}
                          >
                            {creatingClient ? "Saving…" : "Save & Select Client"}
                          </Button>
                        </div>
                      </div>
                    )}
                    <Controller control={control} name="clientId" render={({ field }) => (
                      <Select
                        value={field.value ?? ""}
                        onValueChange={(val) => {
                          field.onChange(val);
                          const selected = (clients ?? []).find(c => c.id === val);
                          if (selected) {
                            setValue("clientPhone", selected.phone || "");
                            setValue("clientEmail", selected.email || "");
                            setValue("clientGstin", (selected as any).gstin || "");
                            setValue("clientAddress", (selected as any).billingAddress || (selected as any).address || "");
                            setValue("clientCity", (selected as any).city || "");
                            setValue("clientState", (selected as any).state || "Maharashtra");
                            setValue("clientPostalCode", (selected as any).postalCode || "");
                            setValue("clientPan", (selected as any).panNumber || "");

                            const cState = ((selected as any).state || "").trim().toLowerCase();
                            const cGstin = ((selected as any).gstin || "").trim();
                            const isInterstate = (!cState.includes("maharashtra") && !cState.includes("mh") && !cGstin.startsWith("27") && cState.length > 0);
                            setValue("gstType", isInterstate ? "IGST" : "CGST_SGST");

                            if ((selected as any).monthlyRetainer) {
                              const ret = Number((selected as any).monthlyRetainer);
                              if (ret > 0) {
                                setValue("lineItems", [{
                                  description: `Digital Marketing & Social Media Retainer - ${new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" })}`,
                                  hsnSac: "998361",
                                  taxPercent: 18,
                                  qty: 1,
                                  unitPrice: ret,
                                }]);
                                toast.success(`✨ Auto-filled ${selected.companyName} retainer (₹${ret.toLocaleString("en-IN")}) with SAC 998361!`);
                              }
                            } else {
                              toast.success(`✨ Auto-filled ${selected.companyName} billing details!`);
                            }
                          }
                        }}
                      >
                        <SelectTrigger className="font-medium text-sm h-10"><SelectValue placeholder="Choose a client from directory…" /></SelectTrigger>
                        <SelectContent>
                          {(clients ?? []).map(c => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )} />
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Enable the Clients section to link an invoice to a saved client.
                  </p>
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label className="text-xs">Billing Address</Label>
                <Input {...register("clientAddress")} placeholder="Street address / Office premises" />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">City</Label>
                <Input {...register("clientCity")} placeholder="e.g. Mumbai, City, Pune" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">State / Place of Supply</Label>
                <Input
                  {...register("clientState", {
                    onChange: (e) => {
                      const st = e.target.value.trim().toLowerCase();
                      const gstin = (watched.clientGstin || "").trim();
                      const isInter = (!st.includes("maharashtra") && !st.includes("mh") && !gstin.startsWith("27") && st.length > 0);
                      setValue("gstType", isInter ? "IGST" : "CGST_SGST");
                    },
                  })}
                  placeholder="Maharashtra"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Postal Code (PIN)</Label>
                <Input {...register("clientPostalCode")} placeholder="e.g. 400001" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Client GSTIN</Label>
                <Input
                  {...register("clientGstin", {
                    onChange: (e) => {
                      const gstin = e.target.value.trim();
                      const st = (watched.clientState || "").trim().toLowerCase();
                      const isInter = (!gstin.startsWith("27") && !st.includes("maharashtra") && !st.includes("mh") && gstin.length >= 2);
                      setValue("gstType", isInter ? "IGST" : "CGST_SGST");
                    },
                  })}
                  placeholder="27AHQPB7460C1ZE"
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Client Phone</Label>
                <Input {...register("clientPhone")} placeholder="+91 Phone number" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Client Email</Label>
                <Input {...register("clientEmail")} type="email" placeholder="billing@client.com" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">PAN (Optional)</Label>
                <Input {...register("clientPan")} placeholder="Client PAN" className="font-mono text-xs" />
              </div>
              <div className="space-y-1.5 flex flex-col justify-end">
                <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-[11px] text-muted-foreground flex items-center justify-between">
                  <span>Tax Mode:</span>
                  <span className="font-semibold text-foreground">
                    {watched.gstType === "IGST" ? "Inter-State (IGST 18%)" : "Intra-State (CGST 9% + SGST 9%)"}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        {/* Line Items: Description, HSN/SAC & Amount (Automated Tax & Totals) */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="text-primary"><IndianRupee className="h-4 w-4" /></span>
                <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Line Items (Services)</h3>
              </div>
              <span className="text-xs text-muted-foreground">
                Default SAC: <code className="font-mono bg-muted px-1.5 py-0.5 rounded text-foreground font-semibold">998361</code> • GST: <code className="font-mono bg-muted px-1.5 py-0.5 rounded text-foreground font-semibold">18%</code> (Automated)
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground font-semibold">
                    <th className="text-left py-2 pr-2 w-8">#</th>
                    <th className="text-left py-2 pr-2 min-w-[240px]">Description *</th>
                    <th className="text-left py-2 pr-2 w-32">HSN / SAC *</th>
                    <th className="text-right py-2 pr-2 w-36">Amount (₹) *</th>
                    {isIGST ? (
                      <th className="text-right py-2 pr-2 w-28">IGST (18%)</th>
                    ) : (
                      <>
                        <th className="text-right py-2 pr-2 w-24">CGST (9%)</th>
                        <th className="text-right py-2 pr-2 w-24">SGST (9%)</th>
                      </>
                    )}
                    <th className="text-right py-2 pr-2 w-32">Total (₹)</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {fields.map((field, idx) => {
                    const it = watched.lineItems?.[idx];
                    const amount = Number(it?.unitPrice ?? 0) * Number(it?.qty ?? 1);
                    const gstRate = Number(it?.taxPercent ?? 18);
                    const taxTotal = (amount * gstRate) / 100;
                    const halfTax = taxTotal / 2;
                    const lineTotal = amount + taxTotal;

                    return (
                      <tr key={field.id} className="align-middle">
                        <td className="py-2.5 pr-2 text-muted-foreground text-xs font-semibold">{idx + 1}</td>
                        <td className="py-2.5 pr-2">
                          <Input
                            {...register(`lineItems.${idx}.description`)}
                            placeholder="e.g. Digital Marketing & Social Media Management Services"
                            className="text-xs h-9 min-w-[220px]"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            {...register(`lineItems.${idx}.hsnSac`)}
                            placeholder="998361"
                            defaultValue="998361"
                            className="text-xs h-9 font-mono"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            type="number"
                            step="any"
                            placeholder="0.00"
                            value={it?.unitPrice != null ? it.unitPrice : ""}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value) || 0;
                              setValue(`lineItems.${idx}.qty`, 1);
                              setValue(`lineItems.${idx}.unitPrice`, val);
                              setValue(`lineItems.${idx}.taxPercent`, 18);
                            }}
                            className="text-xs h-9 font-mono text-right font-medium"
                          />
                        </td>
                        {isIGST ? (
                          <td className="py-2.5 pr-2 text-right text-xs font-mono text-blue-600 font-medium">
                            {s}{taxTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                        ) : (
                          <>
                            <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-600 font-medium">
                              {s}{halfTax.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-600 font-medium">
                              {s}{halfTax.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </>
                        )}
                        <td className="py-2.5 pr-2 text-right text-xs font-bold font-mono">
                          {s}{lineTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className="py-2.5">
                          {fields.length > 1 && (
                            <button
                              type="button"
                              className="text-muted-foreground hover:text-destructive p-1 rounded transition-colors"
                              onClick={() => remove(idx)}
                              title="Remove item"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex items-center justify-between flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs font-medium"
                onClick={() =>
                  append({
                    description: "",
                    hsnSac: "998361",
                    taxPercent: 18,
                    qty: 1,
                    unitPrice: 0,
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" /> Add Another Service Item
              </Button>

              <div className="flex items-center gap-2">
                <Label className="text-xs text-muted-foreground shrink-0">Discount (Optional):</Label>
                <Input {...register("discount")} type="number" placeholder="0" className="w-24 text-xs h-8" />
                <Controller
                  control={control}
                  name="discountType"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger className="w-28 h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="FIXED">Fixed ({s})</SelectItem>
                        <SelectItem value="PERCENT">Percent (%)</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
            </div>

            {/* Financial Totals Breakdown matching 14_Invoice_Format.xlsx */}
            <div className="mt-6 pt-4 border-t border-border flex justify-end">
              <div className="w-full max-w-sm space-y-2 text-sm bg-muted/20 p-4 rounded-xl border border-border">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">Taxable Amount (Subtotal)</span>
                  <span className="font-mono font-medium">{s}{subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>

                {isIGST ? (
                  <div className="flex justify-between items-center text-xs text-blue-600">
                    <span>Integrated Tax (IGST 18%)</span>
                    <span className="font-mono font-medium">{s}{totalTax.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between items-center text-xs text-emerald-600">
                      <span>Central Tax (CGST 9%)</span>
                      <span className="font-mono font-medium">{s}{(totalTax / 2).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between items-center text-xs text-emerald-600">
                      <span>State Tax (SGST 9%)</span>
                      <span className="font-mono font-medium">{s}{(totalTax / 2).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                  </>
                )}

                {discountAmt > 0 && (
                  <div className="flex justify-between items-center text-xs text-destructive">
                    <span>Discount</span>
                    <span className="font-mono">- {s}{discountAmt.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  </div>
                )}

                {(() => {
                  const gross = Math.round(grandTotal);
                  const roundOff = Number((gross - grandTotal).toFixed(2));
                  return (
                    <>
                      {roundOff !== 0 && (
                        <div className="flex justify-between items-center text-xs text-muted-foreground">
                          <span>Round Off</span>
                          <span className="font-mono">{roundOff > 0 ? `+${roundOff}` : roundOff}</span>
                        </div>
                      )}
                      <div className="flex justify-between items-center font-bold border-t border-border pt-2 text-base">
                        <span className="text-foreground">Gross Amount (INR)</span>
                        <span className="font-mono text-primary text-lg">{s}{gross.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                      </div>
                      {gross > 0 && (
                        <div className="text-xs text-muted-foreground italic pt-2 border-t border-dashed border-border/70">
                          <span className="font-semibold text-foreground/80 not-italic">In Words: </span>
                          {amountToWords(gross, watched.currency)}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Notes & Terms (Signature/Stamp is built into 14_Invoice_Format.xlsx) */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="text-primary"><FileText className="h-4 w-4" /></span>
                <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Notes & Terms</h3>
              </div>
              <span className="text-xs text-muted-foreground">
                Official AGENCY OS stamp & signature from <code className="font-mono">14_Invoice_Format.xlsx</code> are applied automatically.
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Terms & Conditions</Label>
                <Textarea {...register("termsAndConditions")} placeholder="Payment due within 30 days…" className="text-xs resize-none h-20" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Notes</Label>
                <Textarea {...register("notes")} placeholder="Thank you for choosing us." className="text-xs resize-none h-20" />
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3 pb-6">
          <Button variant="outline" onClick={onBack}>Cancel</Button>
          <Button onClick={handleSubmit(onSubmit)} disabled={saving} className="gap-1.5 min-w-32">
            <FileText className="h-4 w-4" /> {saving ? "Saving…" : editData ? "Update Invoice" : "Create Invoice"}
          </Button>
        </div>
      </div>
    </div>
  );
}
