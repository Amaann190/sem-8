import { useState, useEffect } from "react";
import { Link } from "wouter";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import { useForm, useFieldArray, Controller } from "react-hook-form";
import { useListClients, getListInvoicesQueryKey, getGetFinancialSummaryQueryKey, getListClientsQueryKey } from "@workspace/api-client-react";
import type { Client } from "@workspace/api-client-react";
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
  Plus, Receipt, ArrowLeft, User, FileText, Download, Sheet,
} from "lucide-react";
import { exportInvoiceToExcel, exportInvoiceToCsv, exportInvoiceToPdf } from "@/lib/invoice-excel-export";
import { computeTotals, resolveInterState, formatINR, currencySymbol, toNumber, hasCompanyState } from "@/lib/money";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, companyAddressLine, ensureCompanySettings, useCompanySettings,
} from "@/hooks/use-company-settings";
import { useConfirm } from "@/components/common/confirm-dialog";
import { LineItem, BuilderForm } from "./invoice-helpers";
import { LineItemsCard, blankLine } from "./invoice-line-items-card";
import { QuickAddClient } from "./quick-add-client";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST, todayIST } from "@/lib/ist";
import { monthLabel } from "@/lib/month-labels";
import { CURRENCIES, currencyOptionLabel } from "@/lib/currencies";
import type { InvoiceData } from "@/lib/pdf-print";

interface SavedInvoiceResponse { number?: string; warnings?: Array<{ message?: string }> }

export function InvoiceBuilder({ onBack, editData }: { onBack: () => void; editData?: Record<string, unknown> | null }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const canViewClients = can(user, "clients.view");
  const canCreateClients = can(user, "clients.create");
  const { data: clients } = useListClients(undefined, {
    query: { enabled: canViewClients } as never,
  });
  const { data: companyData } = useCompanySettings();
  const company = companyData ?? EMPTY_COMPANY;
  const [saving, setSaving] = useState(false);
  const [showNewClient, setShowNewClient] = useState(false);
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
    invoiceDate: (editData?.invoiceDate as string) ?? todayIST(),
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
        const data = await apiJson<{ nextNumber?: string }>(`/api/invoices/next-number?type=${invoiceType}`);
        if (!isCancelled && data?.nextNumber) setValue("invoiceNumber", data.nextNumber);
      } catch {
        // just a suggestion: the server allocates the real number on save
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
  const cancelled = editData?.status === "CANCELLED";
  // A new invoice or a saved draft can still be issued from here.
  const canIssue = !editData || !linesLocked;
  const submitLabel = canIssue ? (editData ? "Issue Invoice" : "Create Invoice") : "Update Invoice";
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
  function currentInvoiceData(): InvoiceData {
    const activeClient = (clients ?? []).find(c => c.id === watched.clientId);
    return {
      number: watched.invoiceNumber || (editData?.number as string | undefined) || undefined,
      status: (editData?.status as string | undefined) ?? "DRAFT",
      invoiceType,
      invoiceDate: watched.invoiceDate,
      dueDate: watched.dueDate,
      currency,
      gstType: interState ? "IGST" : "CGST_SGST",
      clientName: activeClient?.companyName || (editData?.clientName as string | undefined),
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
    if (saving) return;
    const problems = validate(data);
    if (problems.length > 0) {
      toast.error(problems[0], { description: problems.length > 1 ? `${problems.length - 1} more to fix.` : undefined });
      return;
    }
    if (intent === "issue" && canIssue && !(await confirmAction({
      title: "Issue this invoice?",
      description: "An issued invoice cannot be deleted or have its lines edited later; it can only be cancelled or credited. Use Save Draft to keep working on it.",
      confirmLabel: "Issue invoice",
      destructive: false,
    }))) return;

    setSaving(true);
    // A blank field is left out of a new invoice; on a saved one it is sent as null so the old value is removed.
    const blank = editData ? null : undefined;
    // The server computes subtotal, tax and total from these items: no totals are sent.
    const payload: Record<string, unknown> = {
      number: data.invoiceNumber || undefined,
      invoiceType,
      clientId: data.clientId || undefined,
      invoiceDate: data.invoiceDate, dueDate: data.dueDate || blank,
      currency: data.currency, gstType: interState ? "IGST" : "CGST_SGST",
      clientGstin: data.clientGstin || blank, clientPhone: data.clientPhone || blank,
      clientEmail: data.clientEmail || blank, clientPan: data.clientPan || blank,
      billingAddress: data.clientAddress || blank, clientCity: data.clientCity || blank,
      clientPostalCode: data.clientPostalCode || blank, clientState: data.clientState || blank,
      discount: toNumber(data.discount), discountType: data.discountType,
      lineItems: data.lineItems.map(l => ({
        description: l.description.trim(), hsnSac: l.hsnSac || undefined,
        qty: toNumber(l.qty, 1), unitPrice: toNumber(l.unitPrice), taxPercent: toNumber(l.taxPercent),
      })),
      notes: data.notes || blank, termsAndConditions: data.termsAndConditions || blank,
    };
    if (intent === "draft") payload.status = "DRAFT";
    else if (canIssue) payload.status = "SENT";
    try {
      const url = editData ? `/api/invoices/${encodeURIComponent(String(editData.id))}` : "/api/invoices";
      const method = editData ? "PATCH" : "POST";
      const saved = await apiJson<SavedInvoiceResponse | undefined>(url, { method, body: payload });
      if (saved?.number && data.invoiceNumber && saved.number !== data.invoiceNumber) {
        toast.info(`Invoice number ${data.invoiceNumber} was already taken: saved as ${saved.number}.`);
      }
      toast.success(
        intent === "draft" ? "Draft saved" : canIssue ? "Invoice issued!" : "Invoice updated!",
      );
      // The server flags a GST type it could only guess (for example when the company state is not set).
      for (const w of Array.isArray(saved?.warnings) ? saved.warnings : []) {
        if (w?.message) toast.warning(String(w.message), { duration: 12000 });
      }
      qc.invalidateQueries({ queryKey: getListInvoicesQueryKey() });
      qc.invalidateQueries({ queryKey: getGetFinancialSummaryQueryKey() });
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      onBack();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to save invoice"));
    } finally { setSaving(false); }
  }

  /** Run an export, wait for it, and only then report success (or the real error). */
  async function runExport(label: string, fn: (inv: InvoiceData, c: typeof company) => Promise<unknown>) {
    try {
      const c = await ensureCompanySettings(qc);
      // `false` = the browser blocked the print window (a toast already says so)
      if ((await fn(currentInvoiceData(), c)) === false) return;
      toast.success(`${label} ready`);
    } catch (err) {
      toast.error(errorMessage(err, `Could not create the ${label}`));
    }
  }

  /** Copy a directory client's billing details into the form (and, for retainer clients, the retainer line). */
  function applyClient(selected: Client, announce = false) {
    setValue("clientPhone", selected.phone || "");
    setValue("clientEmail", selected.email || "");
    setValue("clientGstin", selected.gstin || "");
    setValue("clientAddress", selected.billingAddress || "");
    setValue("clientCity", selected.city || "");
    setValue("clientState", selected.state || "");
    setValue("clientPostalCode", selected.postalCode || "");
    setValue("clientPan", selected.panNumber || "");
    if (!announce) return;
    const ret = Number(selected.monthlyRetainer);
    if (ret > 0) {
      setValue("lineItems", [{
        description: `Digital Marketing & Social Media Retainer - ${monthLabel(currentMonthIST())}`,
        hsnSac: "998361",
        taxPercent: 18,
        qty: 1,
        unitPrice: ret,
      }]);
      toast.success(`Auto-filled ${selected.companyName} retainer (${formatINR(ret)}) with SAC 998361!`);
    } else {
      toast.success(`Auto-filled ${selected.companyName} billing details!`);
    }
  }

  const SectionHead = ({ icon, title }: { icon: React.ReactNode; title: string }) => (
    <div className="flex items-center gap-2 mb-4 pb-2 border-b border-border">
      <span className="text-primary">{icon}</span>
      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">{title}</h3>
    </div>
  );

  return (
    <div className="min-h-dvh bg-muted/30">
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
            <Sheet className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" /> Excel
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
          <Button size="sm" onClick={handleSubmit((d) => onSubmit(d, "issue"))} disabled={saving || cancelled} className="gap-1.5"
            title={cancelled ? "A cancelled invoice cannot be edited" : undefined}>
            <FileText className="h-3.5 w-3.5" /> {saving ? "Saving…" : submitLabel}
          </Button>
        </div>
      </div>

      <div className="max-w-4xl mx-auto p-6 space-y-5">
        <WriteWithAI
          context="invoice"
          onFill={(fields) => {
            if (typeof fields.currency === "string" && fields.currency) setValue("currency", fields.currency, { shouldDirty: true });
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
                  disabled={linesLocked}
                  className="text-xs"
                >
                  Tax Invoice
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={invoiceType === "PROFORMA" ? "default" : "outline"}
                  onClick={() => setInvoiceType("PROFORMA")}
                  disabled={linesLocked}
                  className="text-xs bg-purple-600 hover:bg-purple-700 text-white"
                >
                  Proforma Invoice (PI)
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Invoice No *</Label>
                <Input aria-label="Invoice No" {...register("invoiceNumber")} readOnly={linesLocked} placeholder="Auto-assigned if blank" />
                <p className="text-xs text-muted-foreground">
                  Leave the suggested number. A typed number must be unused and in the same format (like 0005); it never moves the sequence.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Invoice Date *</Label>
                <Input aria-label="Invoice Date" {...register("invoiceDate")} type="date" readOnly={linesLocked} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Due Date</Label>
                <Input aria-label="Due Date" {...register("dueDate")} type="date" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Currency</Label>
                <Controller control={control} name="currency" render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={linesLocked}>
                    <SelectTrigger aria-label="Currency"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((c) => (

                        <SelectItem key={c.code} value={c.code}>{currencyOptionLabel(c)}</SelectItem>

                      ))}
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
                  <p className="text-xs font-medium text-amber-700" role="alert">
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
                  <div className="text-muted-foreground font-mono text-xs">
                    {[company.bankName, company.bankAccountNumber && `A/C ${company.bankAccountNumber}`, company.ifsc && `IFSC ${company.ifsc}`].filter(Boolean).join(" • ")}
                  </div>
                ) : (
                  <div className="text-muted-foreground text-xs">Bank details not set: Settings &gt; Company</div>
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
              <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-500/20">
                ✨ Saved client details auto-load & auto-persist
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5 sm:col-span-2">
                {canViewClients ? (
                  <>
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold">Select Client *</Label>
                      {canCreateClients && !linesLocked && (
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
                      <QuickAddClient
                        onClose={() => setShowNewClient(false)}
                        onCreated={(created) => {
                          applyClient(created);
                          setValue("clientId", created.id);
                          setShowNewClient(false);
                        }}
                      />
                    )}
                    <Controller control={control} name="clientId" render={({ field }) => (
                      <Select
                        disabled={linesLocked}
                        value={field.value ?? ""}
                        onValueChange={(val) => {
                          field.onChange(val);
                          const selected = (clients ?? []).find(c => c.id === val);
                          if (selected) applyClient(selected, true);
                        }}
                      >
                        <SelectTrigger aria-label="Choose a client from directory" className="font-medium text-sm h-10"><SelectValue placeholder="Choose a client from directory…" /></SelectTrigger>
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
                <Input aria-label="Billing Address" {...register("clientAddress")} placeholder="Street address / Office premises" />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">City</Label>
                <Input aria-label="City" {...register("clientCity")} placeholder="e.g. Mumbai, City, Pune" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">State / Place of Supply</Label>
                <Input aria-label="State / Place of Supply"
                  {...register("clientState")}
                  readOnly={linesLocked}
                  placeholder="e.g. Karnataka"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Postal Code (PIN)</Label>
                <Input aria-label="Postal Code (PIN)" {...register("clientPostalCode")} placeholder="e.g. 400001" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Client GSTIN</Label>
                <Input aria-label="Client GSTIN"
                  {...register("clientGstin")}
                  readOnly={linesLocked}
                  placeholder="15-character GSTIN (if registered)"
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Client Phone</Label>
                <Input aria-label="Client Phone" {...register("clientPhone")} placeholder="+91 Phone number" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Client Email</Label>
                <Input aria-label="Client Email" {...register("clientEmail")} type="email" placeholder="billing@client.com" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">PAN (Optional)</Label>
                <Input aria-label="PAN (Optional)" {...register("clientPan")} placeholder="Client PAN" className="font-mono text-xs" />
              </div>
              <div className="space-y-1.5 flex flex-col justify-end">
                <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-xs text-muted-foreground flex items-center justify-between">
                  <span>Tax Mode:</span>
                  <span className="font-semibold text-foreground">
                    {isIGST ? "Inter-State (IGST)" : "Intra-State (CGST + SGST)"}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
        <LineItemsCard
          register={register}
          control={control}
          fields={fields}
          append={append}
          remove={remove}
          totals={totals}
          isIGST={isIGST}
          linesLocked={linesLocked}
          currency={currency}
          s={s}
          rateLabel={rateLabel}
        />

        {/* Notes & Terms (Signature/Stamp is built into 14_Invoice_Format.xlsx) */}
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="text-primary"><FileText className="h-4 w-4" /></span>
                <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">Notes & Terms</h3>
              </div>
              <span className="text-xs text-muted-foreground">
                Printed on the invoice below the line items.
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Terms & Conditions</Label>
                <Textarea aria-label="Terms & Conditions" {...register("termsAndConditions")} placeholder="Payment due within 30 days…" className="text-xs resize-none h-20" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Notes</Label>
                <Textarea aria-label="Notes" {...register("notes")} placeholder="Thank you for choosing us." className="text-xs resize-none h-20" />
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3 pb-6">
          <Button variant="outline" onClick={onBack}>Cancel</Button>
          <Button onClick={handleSubmit((d) => onSubmit(d, "issue"))} disabled={saving || cancelled} className="gap-1.5 min-w-32">
            <FileText className="h-4 w-4" /> {saving ? "Saving…" : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
