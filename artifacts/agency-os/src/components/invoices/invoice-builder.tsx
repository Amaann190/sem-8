import { useState, useEffect } from "react";
import { Link } from "wouter";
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
  Plus, Trash2, Receipt, ArrowLeft, IndianRupee, User, FileText, Download, Sheet,
} from "lucide-react";
import { exportInvoiceToExcel, exportInvoiceToCsv, exportInvoiceToPdf } from "@/lib/invoice-excel-export";
import { computeTotals, resolveInterState, formatINR, formatNumber, amountInWords, currencySymbol, toNumber, hasCompanyState } from "@/lib/money";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, companyAddressLine, ensureCompanySettings, useCompanySettings,
} from "@/hooks/use-company-settings";
import { useConfirm } from "@/components/common/confirm-dialog";
import { authHeaders, LineItem, BuilderForm } from "./invoice-helpers";

const GST_RATE_PRESETS = [0, 5, 12, 18, 28];

function blankLine(): LineItem {
  return { description: "", hsnSac: "998361", taxPercent: 18, qty: 1, unitPrice: 0 };
}

/** Read the server's error message from a failed response. */
async function responseError(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return (body && typeof body.error === "string" && body.error) || fallback;
}

export function InvoiceBuilder({ onBack, editData }: { onBack: () => void; editData?: Record<string, unknown> | null }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const canViewClients = canManageModule(user, "clients") || canManageModule(user, "invoices") || canManageModule(user, "finance");
  const canCreateClients = canManageModule(user, "clients") || user?.systemRole === "SUPER_ADMIN";
  const { data: clients } = useListClients(undefined, {
    query: { enabled: canViewClients } as any,
  });
  const { data: companyData } = useCompanySettings();
  const company = companyData ?? EMPTY_COMPANY;
  const [saving, setSaving] = useState(false);
  const [showNewClient, setShowNewClient] = useState(false);
  const [creatingClient, setCreatingClient] = useState(false);
  const [newClient, setNewClient] = useState({
    companyName: "",
    gstin: "",
    billingAddress: "",
    city: "",
    state: "",
    postalCode: "",
    phone: "",
    email: "",
    panNumber: "",
  });
  const [invoiceType, setInvoiceType] = useState<"TAX_INVOICE" | "PROFORMA">(
    ((editData?.invoiceType as string) === "PROFORMA" ? "PROFORMA" : "TAX_INVOICE")
  );

  const savedLines = Array.isArray(editData?.lineItems)
    ? (editData!.lineItems as Array<Partial<LineItem>>).map((l) => ({
        description: l.description ?? "",
        hsnSac: l.hsnSac ?? "",
        qty: toNumber(l.qty, 1),
        unitPrice: toNumber(l.unitPrice),
        taxPercent: toNumber(l.taxPercent), // 0 stays 0, never turned into 18
      }))
    : [];
  const defaults: BuilderForm = {
    invoiceNumber: (editData?.number as string) ?? "",
    invoiceDate: (editData?.invoiceDate as string) ?? new Date().toISOString().split("T")[0],
    dueDate: (editData?.dueDate as string) ?? "",
    currency: (editData?.currency as string) ?? "INR",
    gstType: (editData?.gstType as string) ?? "CGST_SGST",
    clientId: (editData?.clientId as string) ?? "",
    clientPhone: (editData?.clientPhone as string) ?? "",
    clientGstin: (editData?.clientGstin as string) ?? "",
    clientAddress: (editData?.billingAddress as string) ?? "",
    clientCity: (editData?.clientCity as string) ?? "",
    clientPostalCode: (editData?.clientPostalCode as string) ?? "",
    clientState: (editData?.clientState as string) ?? "",
    clientEmail: (editData?.clientEmail as string) ?? "",
    clientPan: (editData?.clientPan as string) ?? "",
    lineItems: savedLines.length > 0 ? savedLines : [blankLine()],
    // The raw value and its type are kept apart, so a 10% discount reloads as 10%, not as an amount.
    discount: toNumber(editData?.discount),
    discountType: String(editData?.discountType ?? "FIXED").toUpperCase().startsWith("PERC") ? "PERCENT" : "FIXED",
    termsAndConditions: (editData?.termsAndConditions as string) ?? "",
    notes: (editData?.notes as string) ?? "",
  };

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

  // Tax mode follows the place of supply vs the company state (never a hard-coded state).
  const interState = resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    supplyState: watched.clientState,
    supplyGstin: watched.clientGstin,
    gstType: watched.gstType,
  });
  // Without a company state the GST type cannot be decided from the places of supply: say so, never fall back silently.
  const companyStateKnown = hasCompanyState(company);
  const companyStateLoaded = companyData !== undefined;
  // An issued invoice keeps its lines, discount and tax: the server refuses edits (409), so the form is read-only there.
  const linesLocked = Boolean(editData && String(editData.status ?? "DRAFT") !== "DRAFT");
  const currency = watched.currency ?? "INR";
  const s = currencySymbol(currency);

  // Live preview only: the server computes and stores the real totals when you save.
  const lines = watched.lineItems ?? [];
  const totals = computeTotals({
    lines,
    discount: watched.discount,
    discountType: watched.discountType,
    interState,
  });
  const discountAmt = totals.discount;
  const grandTotal = totals.total;
  const isIGST = interState;
  // " 18%" when every taxed line has the same rate, " (mixed rates)" otherwise; half for CGST / SGST.
  const rateLabel = (half: boolean) => {
    const rates = Array.from(new Set(totals.lines.filter((l) => l.taxable > 0).map((l) => l.taxPercent)));
    if (rates.length === 0) return "";
    return rates.length === 1 ? ` ${half ? rates[0] / 2 : rates[0]}%` : " (mixed rates)";
  };

  /** The invoice as the print and export code expects it (no id, so totals are computed live). */
  function currentInvoiceData(): any {
    const activeClient: any = (clients ?? []).find(c => c.id === watched.clientId);
    return {
      number: watched.invoiceNumber || (editData as any)?.number || undefined,
      invoiceType,
      invoiceDate: watched.invoiceDate,
      dueDate: watched.dueDate,
      currency,
      gstType: interState ? "IGST" : "CGST_SGST",
      clientName: activeClient?.companyName || (editData as any)?.clientName,
      billingAddress: watched.clientAddress || activeClient?.billingAddress,
      clientCity: watched.clientCity || activeClient?.city,
      clientState: watched.clientState || activeClient?.state,
      clientPostalCode: watched.clientPostalCode || activeClient?.postalCode,
      clientGstin: watched.clientGstin || activeClient?.gstin,
      placeOfSupply: watched.clientState || activeClient?.state || "",
      lineItems: lines.map((l) => ({
        description: l.description, hsnSac: l.hsnSac,
        qty: toNumber(l.qty, 1), unitPrice: toNumber(l.unitPrice), taxPercent: toNumber(l.taxPercent),
      })),
      discount: toNumber(watched.discount),
      discountType: watched.discountType,
      notes: watched.notes,
      termsAndConditions: watched.termsAndConditions,
    };
  }

  /** Returns a list of problems that block saving, or an empty list. */
  function validate(data: BuilderForm): string[] {
    const problems: string[] = [];
    if (canViewClients && !data.clientId) problems.push("Choose a client.");
    const rows = data.lineItems ?? [];
    if (rows.length === 0) problems.push("Add at least one line item.");
    rows.forEach((l, i) => {
      const n = i + 1;
      if (!String(l.description ?? "").trim()) problems.push(`Line ${n}: enter a description.`);
      if (!(toNumber(l.qty, NaN) > 0)) problems.push(`Line ${n}: quantity must be more than 0.`);
      if (!(toNumber(l.unitPrice, NaN) >= 0)) problems.push(`Line ${n}: rate cannot be negative.`);
      const tax = toNumber(l.taxPercent, NaN);
      if (!(tax >= 0 && tax <= 100)) problems.push(`Line ${n}: tax must be between 0 and 100.`);
    });
    const disc = toNumber(data.discount, NaN);
    if (!(disc >= 0)) problems.push("Discount cannot be negative.");
    else if (data.discountType === "PERCENT" && disc > 100) problems.push("A percentage discount cannot be more than 100%.");
    else if (data.discountType !== "PERCENT" && disc > totals.subtotal - totals.lineDiscount) problems.push("Discount cannot be more than the invoice value.");
    return problems;
  }

  async function onSubmit(data: BuilderForm, intent: "draft" | "issue" = "issue") {
    const problems = validate(data);
    if (problems.length > 0) {
      toast.error(problems[0], { description: problems.length > 1 ? `${problems.length - 1} more to fix.` : undefined });
      return;
    }
    if (intent === "issue" && !editData && !(await confirmAction({
      title: "Issue this invoice?",
      description: "An issued invoice cannot be deleted or have its lines edited later; it can only be cancelled or credited. Use Save Draft to keep working on it.",
      confirmLabel: "Issue invoice",
      destructive: false,
    }))) return;

    setSaving(true);
    // The server computes subtotal, tax and total from these items: no totals are sent.
    const payload: Record<string, unknown> = {
      number: data.invoiceNumber || undefined,
      invoiceType,
      clientId: data.clientId || undefined,
      invoiceDate: data.invoiceDate, dueDate: data.dueDate || undefined,
      currency: data.currency, gstType: interState ? "IGST" : "CGST_SGST",
      clientGstin: data.clientGstin || undefined, clientPhone: data.clientPhone || undefined,
      clientEmail: data.clientEmail || undefined, clientPan: data.clientPan || undefined,
      billingAddress: data.clientAddress || undefined, clientCity: data.clientCity || undefined,
      clientPostalCode: data.clientPostalCode || undefined, clientState: data.clientState || undefined,
      discount: toNumber(data.discount), discountType: data.discountType,
      lineItems: data.lineItems.map(l => ({
        description: l.description.trim(), hsnSac: l.hsnSac || undefined,
        qty: toNumber(l.qty, 1), unitPrice: toNumber(l.unitPrice), taxPercent: toNumber(l.taxPercent),
      })),
      notes: data.notes || undefined, termsAndConditions: data.termsAndConditions || undefined,
    };
    if (intent === "draft") payload.status = "DRAFT";
    else if (!editData) payload.status = "SENT";
    try {
      const url = editData ? `/api/invoices/${(editData as Record<string, string>).id}` : "/api/invoices";
      const method = editData ? "PATCH" : "POST";
      const res = await fetch(url, { method, headers: authHeaders(true), body: JSON.stringify(payload) });
      if (!res.ok) throw new Error(await responseError(res, "Failed to save invoice"));
      const saved = await res.json().catch(() => null);
      if (saved?.number && data.invoiceNumber && saved.number !== data.invoiceNumber) {
        toast.info(`Invoice number ${data.invoiceNumber} was already taken: saved as ${saved.number}.`);
      }
      toast.success(
        intent === "draft" ? "Draft saved" : editData ? "Invoice updated!" : "Invoice issued!",
      );
      // The server flags a GST type it could only guess (for example when the company state is not set).
      for (const w of Array.isArray(saved?.warnings) ? saved.warnings : []) {
        if (w?.message) toast.warning(String(w.message), { duration: 12000 });
      }
      qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      onBack();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save invoice");
    } finally { setSaving(false); }
  }

  /** Run an export, wait for it, and only then report success (or the real error). */
  async function runExport(label: string, fn: (inv: any, c: typeof company) => Promise<void>) {
    try {
      const c = await ensureCompanySettings(qc);
      await fn(currentInvoiceData(), c);
      toast.success(`${label} ready`);
    } catch (err: any) {
      toast.error(err?.message || `Could not create the ${label}`);
    }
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
            onClick={() => runExport("Excel invoice (.xlsx)", exportInvoiceToExcel)}
          >
            <Sheet className="h-3.5 w-3.5 text-emerald-600" /> Excel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-blue-700 dark:text-blue-400 border-blue-500/30 hover:bg-blue-50 dark:hover:bg-blue-950/30"
            onClick={() => runExport("CSV invoice (.csv)", exportInvoiceToCsv)}
          >
            <Download className="h-3.5 w-3.5 text-blue-600" /> CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-indigo-700 dark:text-indigo-400 border-indigo-500/30 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
            title="Open the printable invoice (Save as PDF)"
            onClick={() => runExport("PDF invoice", exportInvoiceToPdf)}
          >
            <Download className="h-3.5 w-3.5" /> PDF
          </Button>
          <Button variant="outline" size="sm" onClick={handleSubmit((d) => onSubmit(d, "draft"))} disabled={saving || linesLocked}
            title={linesLocked ? "An issued invoice cannot go back to draft" : undefined}>
            Save Draft
          </Button>
          <Button size="sm" onClick={handleSubmit((d) => onSubmit(d, "issue"))} disabled={saving} className="gap-1.5">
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
              setValue("lineItems", fields.lineItems.map((l: any) => ({
                description: String(l.description ?? ""),
                hsnSac: String(l.hsnSac ?? ""),
                qty: toNumber(l.qty, 1),
                unitPrice: toNumber(l.unitPrice),
                taxPercent: toNumber(l.taxPercent, 18),
              })), { shouldDirty: true });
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
                <Input {...register("invoiceNumber")} placeholder="Auto-assigned if blank" />
                <p className="text-[10px] text-muted-foreground">
                  Leave the suggested number. A typed number must be unused and in the same format (like 0005); it never moves the sequence.
                </p>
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
                <Label className="text-xs">GST Type (from place of supply)</Label>
                <div className="h-9 rounded-md border border-input bg-muted/40 px-3 flex items-center text-sm">
                  {isIGST ? "IGST (Inter-State)" : "CGST + SGST (Intra-State)"}
                </div>
                {companyStateLoaded && !companyStateKnown && (
                  <p className="text-[11px] font-medium text-amber-700" role="alert">
                    Company state is not set, so CGST + SGST is only a default. Set it in{" "}
                    <Link href="/settings" className="underline">Settings &gt; Company</Link> before issuing out-of-state invoices.
                  </p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Issuer details: read from Settings > Company (never typed or hard-coded here) */}
        <Card className="border-primary/20 bg-linear-to-r from-primary/5 via-card to-background">
          <CardContent className="p-5">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3.5">
                {company.logoUrl ? (
                  <img src={company.logoUrl} alt="" className="w-12 h-12 rounded-xl object-contain border border-border bg-background" />
                ) : null}
                <div>
                  <h2 className="font-bold text-base tracking-tight text-foreground">
                    {company.legalName || "Company name not set"}
                  </h2>
                  {companyAddressLine(company) && (
                    <p className="text-xs text-muted-foreground mt-0.5">{companyAddressLine(company)}</p>
                  )}
                  {(company.email || company.phone) && (
                    <p className="text-xs text-muted-foreground mt-0.5">{[company.email, company.phone].filter(Boolean).join(" • ")}</p>
                  )}
                </div>
              </div>
              <div className="text-right text-xs space-y-1">
                {company.gstin ? (
                  <div className="font-mono font-semibold text-primary">GSTIN: {company.gstin}</div>
                ) : (
                  <div className="font-semibold text-destructive">
                    {COMPANY_GSTIN_WARNING}{" "}
                    <Link href="/settings" className="underline">Open settings</Link>
                  </div>
                )}
                {companyStateLoaded && !companyStateKnown && (
                  <div className="font-semibold text-amber-700">
                    Company state not set: Settings &gt; Company (needed to choose IGST or CGST + SGST)
                  </div>
                )}
                {company.bankAccountNumber || company.ifsc ? (
                  <div className="text-muted-foreground font-mono text-[11px]">
                    {[company.bankName, company.bankAccountNumber && `A/C ${company.bankAccountNumber}`, company.ifsc && `IFSC ${company.ifsc}`].filter(Boolean).join(" • ")}
                  </div>
                ) : (
                  <div className="text-muted-foreground text-[11px]">Bank details not set: Settings &gt; Company</div>
                )}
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
                            placeholder="Client GSTIN (if registered)"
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
                            placeholder="State (as on GST registration)"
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
                                setValue("clientState", created.state || "");
                                setValue("clientPostalCode", created.postalCode || "");
                                setValue("clientPan", created.panNumber || "");
                                setShowNewClient(false);
                                setNewClient({ companyName: "", gstin: "", billingAddress: "", city: "", state: "", postalCode: "", phone: "", email: "", panNumber: "" });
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
                            setValue("clientState", (selected as any).state || "");
                            setValue("clientPostalCode", (selected as any).postalCode || "");
                            setValue("clientPan", (selected as any).panNumber || "");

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
                                toast.success(`✨ Auto-filled ${selected.companyName} retainer (${formatINR(ret)}) with SAC 998361!`);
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
                  {...register("clientState")}
                  placeholder="e.g. Karnataka"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Postal Code (PIN)</Label>
                <Input {...register("clientPostalCode")} placeholder="e.g. 400001" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Client GSTIN</Label>
                <Input
                  {...register("clientGstin")}
                  placeholder="15-character GSTIN (if registered)"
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
                    {isIGST ? "Inter-State (IGST)" : "Intra-State (CGST + SGST)"}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        {/* Line Items: every line is saved, previewed, printed and exported (no row limit) */}
        <Card>
          <CardContent className="p-5">
            {linesLocked && (
              <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                This invoice is issued, so its lines, discount and tax cannot be edited. To change them, cancel it (with a reason) and issue a new invoice.
              </div>
            )}
            <fieldset disabled={linesLocked} className="m-0 min-w-0 border-0 p-0">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="text-primary"><IndianRupee className="h-4 w-4" /></span>
                <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Line Items (Services)</h3>
              </div>
              <span className="text-xs text-muted-foreground">
                {fields.length} {fields.length === 1 ? "line" : "lines"} • Tax is calculated per line on the value after discount
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground font-semibold">
                    <th className="text-left py-2 pr-2 w-8">#</th>
                    <th className="text-left py-2 pr-2 min-w-[220px]">Description *</th>
                    <th className="text-left py-2 pr-2 w-28">HSN / SAC</th>
                    <th className="text-right py-2 pr-2 w-20">Qty *</th>
                    <th className="text-right py-2 pr-2 w-28">Rate ({s}) *</th>
                    <th className="text-right py-2 pr-2 w-20">Tax % *</th>
                    <th className="text-right py-2 pr-2 w-28">Amount ({s})</th>
                    {isIGST ? (
                      <th className="text-right py-2 pr-2 w-24">IGST</th>
                    ) : (
                      <>
                        <th className="text-right py-2 pr-2 w-24">CGST</th>
                        <th className="text-right py-2 pr-2 w-24">SGST</th>
                      </>
                    )}
                    <th className="text-right py-2 pr-2 w-28">Total ({s})</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {fields.map((field, idx) => {
                    const calc = totals.lines[idx];
                    return (
                      <tr key={field.id} className="align-middle">
                        <td className="py-2.5 pr-2 text-muted-foreground text-xs font-semibold">{idx + 1}</td>
                        <td className="py-2.5 pr-2">
                          <Input
                            {...register(`lineItems.${idx}.description`)}
                            placeholder="e.g. Social media management, May"
                            className="text-xs h-9 min-w-[200px]"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            {...register(`lineItems.${idx}.hsnSac`)}
                            placeholder="998361"
                            className="text-xs h-9 font-mono"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            type="number"
                            step="any"
                            min={0}
                            {...register(`lineItems.${idx}.qty`, { valueAsNumber: true })}
                            className="text-xs h-9 font-mono text-right"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            type="number"
                            step="any"
                            min={0}
                            placeholder="0.00"
                            {...register(`lineItems.${idx}.unitPrice`, { valueAsNumber: true })}
                            className="text-xs h-9 font-mono text-right font-medium"
                          />
                        </td>
                        <td className="py-2.5 pr-2">
                          <Input
                            type="number"
                            step="any"
                            min={0}
                            max={100}
                            list="gst-rate-presets"
                            {...register(`lineItems.${idx}.taxPercent`, { valueAsNumber: true })}
                            className="text-xs h-9 font-mono text-right"
                          />
                        </td>
                        <td className="py-2.5 pr-2 text-right text-xs font-mono">
                          {formatNumber(calc?.lineSubtotal ?? 0)}
                        </td>
                        {isIGST ? (
                          <td className="py-2.5 pr-2 text-right text-xs font-mono text-blue-600 font-medium">
                            {formatNumber(calc?.igst ?? 0)}
                          </td>
                        ) : (
                          <>
                            <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-600 font-medium">
                              {formatNumber(calc?.cgst ?? 0)}
                            </td>
                            <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-600 font-medium">
                              {formatNumber(calc?.sgst ?? 0)}
                            </td>
                          </>
                        )}
                        <td className="py-2.5 pr-2 text-right text-xs font-bold font-mono">
                          {formatNumber(calc?.total ?? 0)}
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
              <datalist id="gst-rate-presets">
                {GST_RATE_PRESETS.map((r) => <option key={r} value={r} />)}
              </datalist>
            </div>

            <div className="mt-4 flex items-center justify-between flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs font-medium"
                onClick={() => append(blankLine())}
              >
                <Plus className="h-3.5 w-3.5" /> Add Another Service Item
              </Button>

              <div className="flex items-center gap-2">
                <Label className="text-xs text-muted-foreground shrink-0">Discount (Optional):</Label>
                <Input
                  {...register("discount", { valueAsNumber: true })}
                  type="number"
                  step="any"
                  min={0}
                  placeholder="0"
                  className="w-24 text-xs h-8"
                />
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

            {/* Live preview. The server recalculates and stores the final totals on save. */}
            <div className="mt-6 pt-4 border-t border-border flex justify-end">
              <div className="w-full max-w-sm space-y-2 text-sm bg-muted/20 p-4 rounded-xl border border-border">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="font-mono font-medium">{formatINR(totals.subtotal, { currency })}</span>
                </div>

                {discountAmt > 0 && (
                  <>
                    <div className="flex justify-between items-center text-xs text-destructive">
                      <span>Discount (before tax)</span>
                      <span className="font-mono">- {formatINR(discountAmt, { currency })}</span>
                    </div>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-muted-foreground">Taxable Amount</span>
                      <span className="font-mono font-medium">{formatINR(totals.taxable, { currency })}</span>
                    </div>
                  </>
                )}

                {isIGST ? (
                  <div className="flex justify-between items-center text-xs text-blue-600">
                    <span>Integrated Tax (IGST{rateLabel(false)})</span>
                    <span className="font-mono font-medium">{formatINR(totals.igst, { currency })}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between items-center text-xs text-emerald-600">
                      <span>Central Tax (CGST{rateLabel(true)})</span>
                      <span className="font-mono font-medium">{formatINR(totals.cgst, { currency })}</span>
                    </div>
                    <div className="flex justify-between items-center text-xs text-emerald-600">
                      <span>State Tax (SGST{rateLabel(true)})</span>
                      <span className="font-mono font-medium">{formatINR(totals.sgst, { currency })}</span>
                    </div>
                  </>
                )}

                <div className="flex justify-between items-center font-bold border-t border-border pt-2 text-base">
                  <span className="text-foreground">Total ({currency})</span>
                  <span className="font-mono text-primary text-lg">{formatINR(grandTotal, { currency })}</span>
                </div>
                {grandTotal > 0 && (
                  <div className="text-xs text-muted-foreground italic pt-2 border-t border-dashed border-border/70">
                    <span className="font-semibold text-foreground/80 not-italic">In Words: </span>
                    {amountInWords(grandTotal, currency)}
                  </div>
                )}
              </div>
            </div>
            </fieldset>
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
          <Button onClick={handleSubmit((d) => onSubmit(d, "issue"))} disabled={saving} className="gap-1.5 min-w-32">
            <FileText className="h-4 w-4" /> {saving ? "Saving…" : editData ? "Update Invoice" : "Create Invoice"}
          </Button>
        </div>
      </div>
    </div>
  );
}
