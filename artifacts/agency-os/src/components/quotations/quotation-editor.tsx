import { useForm, useFieldArray, Controller } from "react-hook-form";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import {
  useCreateQuotation, useUpdateQuotation,
  useListClients, getListQuotationsQueryKey,
} from "@workspace/api-client-react";
import type { QuotationInput } from "@workspace/api-client-react";
import { errorMessage } from "@/lib/api-fetch";
import { CURRENCIES, currencyOptionLabel } from "@/lib/currencies";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Plus, Trash2, ChevronLeft, Save,
  Building2, User, Package, Calculator, StickyNote, PenLine,
} from "lucide-react";
import { GST_RATES, QuotationFormValues } from "./quotation-helpers";
import {
  computeTotals, resolveInterState, formatNumber, formatINR, amountInWords, currencySymbol, toNumber,
} from "@/lib/money";
import { useCompanySettings, EMPTY_COMPANY } from "@/hooks/use-company-settings";

function SectionCard({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="bg-card border border-border rounded-xl p-5 space-y-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-foreground border-b border-border pb-3">
        <span className="text-primary">{icon}</span>
        <span>{title}</span>
      </div>
      {children}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

type SavedLine = { itemName?: string | null; description?: string | null; hsnSac?: string | null; taxPercent?: unknown; qty?: unknown; unitPrice?: unknown };

export function QuotationEditor({
  existing,
  onBack,
  onSaved,
}: {
  existing?: Record<string, unknown>;
  onBack: () => void;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { data: clients } = useListClients(undefined, {
    query: { enabled: can(user, "clients.view") } as never,
  });

  const createMutation = useCreateQuotation({
    mutation: {
      onSuccess: () => {
        toast.success("Quotation created");
        qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
        onSaved();
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to create quotation")),
    },
  });

  const updateMutation = useUpdateQuotation({
    mutation: {
      onSuccess: () => {
        toast.success("Quotation updated");
        qc.invalidateQueries({ queryKey: getListQuotationsQueryKey() });
        onSaved();
      },
      onError: (err: unknown) => toast.error(errorMessage(err, "Failed to update quotation")),
    },
  });

  const { data: companyData } = useCompanySettings();
  const company = companyData ?? EMPTY_COMPANY;
  // An invoiced quotation is the record of what was billed: the server refuses changes to it.
  const converted = Boolean(existing?.convertedInvoiceId);

  const defaults: QuotationFormValues = {
    number: (existing?.number as string) ?? "",
    currency: (existing?.currency as string) ?? "INR",
    clientId: (existing?.clientId as string) ?? "",
    clientPhone: (existing?.clientPhone as string) ?? "",
    clientEmail: (existing?.clientEmail as string) ?? "",
    clientGstin: (existing?.clientGstin as string) ?? "",
    clientAddress: (existing?.clientAddress as string) ?? "",
    clientCity: (existing?.clientCity as string) ?? "",
    clientState: (existing?.clientState as string) ?? "",
    // The table column is `client_postal`
    clientPostalCode: ((existing?.clientPostal ?? existing?.clientPostalCode) as string) ?? "",
    lineItems: Array.isArray(existing?.lineItems) && (existing!.lineItems as SavedLine[]).length > 0
      ? (existing!.lineItems as SavedLine[]).map((l) => ({
          itemName: l.itemName ?? l.description ?? "",
          description: l.itemName ? (l.description ?? "") : "",
          hsnSac: l.hsnSac ?? "",
          taxPercent: toNumber(l.taxPercent), // 0 stays 0
          qty: toNumber(l.qty, 1),
          unitPrice: toNumber(l.unitPrice),
        }))
      : [{ itemName: "", description: "", hsnSac: "", taxPercent: 18, qty: 1, unitPrice: 0 }],
    discount: Number(existing?.discount ?? 0),
    discountType: String(existing?.discountType ?? "AMOUNT").toUpperCase().startsWith("PERC") ? "PERCENT" : "AMOUNT",
    validUntil: (existing?.validUntil as string) ?? "",
    notes: (existing?.notes as string) ?? "",
    termsAndConditions: (existing?.termsAndConditions as string) ?? "",
    signatureText: (existing?.signatureText as string) ?? "",
  };

  const { register, control, handleSubmit, watch, setValue } = useForm<QuotationFormValues>({
    defaultValues: defaults,
  });

  const { fields, append, remove } = useFieldArray({
    control,
    name: "lineItems",
  });

  const watchedItems = watch("lineItems");
  const watchedDiscount = watch("discount") || 0;
  const watchedDiscountType = watch("discountType");
  const watchedCurrency = watch("currency") || "INR";
  const watchedState = watch("clientState");
  const watchedGstin = watch("clientGstin");
  const symbol = currencySymbol(watchedCurrency);

  // Same rule as invoices (lib/money.ts): per-line tax, discount before tax, CGST+SGST or IGST by state.
  const interState = resolveInterState({
    companyStateCode: company.stateCode,
    companyState: company.state,
    companyGstin: company.gstin,
    supplyState: watchedState,
    supplyGstin: watchedGstin,
  });
  // Live preview only. The server computes and stores the real totals when you save.
  const totals = computeTotals({
    lines: watchedItems ?? [],
    discount: watchedDiscount,
    discountType: watchedDiscountType,
    interState,
  });
  const itemTotals = totals.lines;
  const subtotal = totals.subtotal;
  const totalCgst = totals.cgst;
  const totalSgst = totals.sgst;
  const totalIgst = totals.igst;
  const discountAmt = totals.discount;
  const grandTotal = totals.total;

  function validate(values: QuotationFormValues): string[] {
    const problems: string[] = [];
    (values.lineItems ?? []).forEach((l, i) => {
      if (!String(l.itemName ?? "").trim()) problems.push(`Line ${i + 1}: enter an item name.`);
      if (!(toNumber(l.qty, NaN) > 0)) problems.push(`Line ${i + 1}: quantity must be more than 0.`);
      if (!(toNumber(l.unitPrice, NaN) >= 0)) problems.push(`Line ${i + 1}: rate cannot be negative.`);
      const tax = toNumber(l.taxPercent, NaN);
      if (!(tax >= 0 && tax <= 100)) problems.push(`Line ${i + 1}: tax must be between 0 and 100.`);
    });
    const disc = toNumber(values.discount, NaN);
    if (!(disc >= 0)) problems.push("Discount cannot be negative.");
    else if (values.discountType === "PERCENT" && disc > 100) problems.push("A percentage discount cannot be more than 100%.");
    else if (values.discountType !== "PERCENT" && disc > subtotal - totals.lineDiscount) problems.push("Discount cannot be more than the quotation value.");
    return problems;
  }

  function onSubmit(values: QuotationFormValues) {
    const problems = validate(values);
    if (problems.length > 0) {
      toast.error(problems[0], { description: problems.length > 1 ? `${problems.length - 1} more to fix.` : undefined });
      return;
    }
    // Totals are not sent: the server computes them from the items. Only fields the quotation
    // table really stores are sent (no title, no business* fields; postal code is `clientPostal`).
    const { clientPostalCode, ...rest } = values;
    if (isPending) return;
    const payload: QuotationInput = {
      ...rest,
      clientPostal: clientPostalCode,
      lineItems: values.lineItems.map((l) => ({
        itemName: l.itemName.trim(),
        description: l.description || undefined,
        hsnSac: l.hsnSac || undefined,
        qty: toNumber(l.qty, 1),
        unitPrice: toNumber(l.unitPrice),
        taxPercent: toNumber(l.taxPercent),
      })),
      discount: toNumber(values.discount),
      clientId: values.clientId || undefined,
    };

    if (existing?.id) {
      updateMutation.mutate({ id: existing.id as string, data: payload });
    } else {
      createMutation.mutate({ data: payload });
    }
  }

  const isPending = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto animated-fade-in">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={onBack} className="gap-1 text-muted-foreground">
          <ChevronLeft className="h-4 w-4" /> Back to Quotations
        </Button>
        <h1 className="text-xl font-bold font-heading">
          {existing?.id ? "Edit Quotation" : "New Quotation"}
        </h1>
        <Button size="sm" className="gap-1.5" onClick={handleSubmit(onSubmit)} disabled={isPending || converted}>
          <Save className="h-4 w-4" />
          {isPending ? "Saving…" : "Save & Continue"}
        </Button>
      </div>

      {converted && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
          This quotation has been converted to an invoice, so it can no longer be changed.
        </p>
      )}

      <WriteWithAI
        context="quotation"
        onFill={(fields) => {
          if (fields.currency) setValue("currency", fields.currency, { shouldDirty: true });
          if (fields.notes) setValue("notes", fields.notes, { shouldDirty: true });
          if (fields.termsAndConditions) setValue("termsAndConditions", fields.termsAndConditions, { shouldDirty: true });
          if (Array.isArray(fields.lineItems) && fields.lineItems.length > 0) {
            setValue("lineItems", fields.lineItems, { shouldDirty: true });
          }
        }}
      />

      <div className="space-y-6">
        <SectionCard icon={<Building2 className="h-4 w-4" />} title="Basic Details">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Currency">
              <Controller
                control={control}
                name="currency"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger aria-label="Currency" className="text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((c) => (

                        <SelectItem key={c.code} value={c.code}>{currencyOptionLabel(c)}</SelectItem>

                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>

            <Field label="Valid Until">
              <Input aria-label="Valid until" {...register("validUntil")} type="date" className="text-sm" />
            </Field>
          </div>
        </SectionCard>

        <SectionCard icon={<User className="h-4 w-4" />} title="Client Details">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Select Client">
              <Controller
                control={control}
                name="clientId"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(val: string) => {
                      field.onChange(val);
                      const c = clients?.find((cl) => cl.id === val);
                      if (c) {
                        // Every field is replaced, so nothing of the previous client stays behind.
                        setValue("clientPhone", c.phone ?? "");
                        setValue("clientEmail", c.email ?? "");
                        setValue("clientGstin", c.gstin ?? "");
                        setValue("clientAddress", c.billingAddress ?? "");
                        setValue("clientCity", c.city ?? "");
                        setValue("clientState", c.state ?? "");
                        setValue("clientPostalCode", c.postalCode ?? "");
                      }
                    }}
                  >
                    <SelectTrigger aria-label="Choose a client" className="text-sm"><SelectValue placeholder="Choose a client" /></SelectTrigger>
                    <SelectContent>
                      {(clients ?? []).map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>

            <Field label="Client Phone">
              <Input aria-label="Phone" {...register("clientPhone")} placeholder="+91 98765 43210" className="text-sm" />
            </Field>

            <Field label="Client Email">
              <Input aria-label="Email" {...register("clientEmail")} type="email" placeholder="client@company.com" className="text-sm" />
            </Field>

            <Field label="Client GSTIN">
              <Input aria-label="GSTIN" {...register("clientGstin")} placeholder="15-character GSTIN" className="text-sm" />
            </Field>

            <Field label="Address">
              <Input aria-label="Street Address" {...register("clientAddress")} placeholder="Street Address" className="text-sm" />
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 col-span-1 sm:col-span-3">
              <Field label="City">
                <Input aria-label="City" {...register("clientCity")} placeholder="City" className="text-sm" />
              </Field>
              <Field label="State">
                <Input aria-label="State" {...register("clientState")} placeholder="State" className="text-sm" />
              </Field>
              <Field label="PIN Code">
                <Input aria-label="PIN Code" {...register("clientPostalCode")} placeholder="PIN Code" className="text-sm" />
              </Field>
            </div>
          </div>
        </SectionCard>

        <SectionCard icon={<Package className="h-4 w-4" />} title="Line Items">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-xs text-left">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-semibold">
                  <th className="py-2 pr-2 min-w-[200px]">Item Name</th>
                  <th className="py-2 pr-2 w-20">HSN/SAC</th>
                  <th className="py-2 pr-2 w-24">GST %</th>
                  <th className="py-2 pr-2 w-20 text-right">Qty</th>
                  <th className="py-2 pr-2 w-28 text-right">Rate</th>
                  <th className="py-2 pr-2 w-24 text-right">Amount</th>
                  {interState ? (
                    <th className="py-2 pr-2 w-24 text-right">IGST</th>
                  ) : (
                    <>
                      <th className="py-2 pr-2 w-20 text-right">CGST</th>
                      <th className="py-2 pr-2 w-20 text-right">SGST</th>
                    </>
                  )}
                  <th className="py-2 pr-2 w-28 text-right">Total</th>
                  <th className="py-2 w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {fields.map((field, idx) => {
                  const t = itemTotals[idx] ?? { lineSubtotal: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
                  return (
                    <tr key={field.id} className="group">
                      <td className="py-2 pr-2">
                        <Input aria-label="Item name"
                          {...register(`lineItems.${idx}.itemName`)}
                          placeholder="Item name"
                          className="text-xs h-8"
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <Input aria-label="HSN or SAC code"
                          {...register(`lineItems.${idx}.hsnSac`)}
                          placeholder="9983"
                          className="text-xs h-8"
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <Controller
                          control={control}
                          name={`lineItems.${idx}.taxPercent`}
                          render={({ field: f }) => (
                            <Select value={String(f.value)} onValueChange={(v) => f.onChange(Number(v))}>
                              <SelectTrigger aria-label="Tax percent" className="text-xs h-8"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {GST_RATES.map((r) => (
                                  <SelectItem key={r} value={String(r)} className="text-xs">{r}%</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <Input aria-label="Quantity"
                          {...register(`lineItems.${idx}.qty`, { valueAsNumber: true })}
                          type="number"
                          min={0}
                          step="any"
                          className="text-xs h-8 text-right"
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <Input aria-label="Unit price"
                          {...register(`lineItems.${idx}.unitPrice`, { valueAsNumber: true })}
                          type="number"
                          min={0}
                          step="0.01"
                          className="text-xs h-8 text-right"
                        />
                      </td>
                      <td className="py-2 pr-2 text-right text-muted-foreground">
                        {symbol}{formatNumber(t.lineSubtotal)}
                      </td>
                      {interState ? (
                        <td className="py-2 pr-2 text-right text-muted-foreground">
                          {symbol}{formatNumber(t.igst)}
                        </td>
                      ) : (
                        <>
                          <td className="py-2 pr-2 text-right text-muted-foreground">
                            {symbol}{formatNumber(t.cgst)}
                          </td>
                          <td className="py-2 pr-2 text-right text-muted-foreground">
                            {symbol}{formatNumber(t.sgst)}
                          </td>
                        </>
                      )}
                      <td className="py-2 pr-2 text-right font-semibold">
                        {symbol}{formatNumber(t.total)}
                      </td>
                      <td className="py-2">
                        <Button aria-label="Remove line item"
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity"
                          onClick={() => remove(idx)}
                          disabled={fields.length === 1}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3 gap-1.5 text-xs"
            onClick={() => append({ itemName: "", description: "", hsnSac: "", taxPercent: 18, qty: 1, unitPrice: 0 })}
          >
            <Plus className="h-3 w-3" /> Add New Line
          </Button>
        </SectionCard>

        <SectionCard icon={<Calculator className="h-4 w-4" />} title="Summary">
          <div className="max-w-sm ml-auto space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Amount</span>
              <span>{formatINR(subtotal, { currency: watchedCurrency })}</span>
            </div>
            <div className="flex items-center justify-between text-sm">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Discount</span>
                <div className="flex items-center gap-1">
                  <Input aria-label="Discount"
                    {...register("discount", { valueAsNumber: true })}
                    type="number"
                    min={0}
                    step="0.01"
                    className="text-xs h-7 w-20"
                  />
                  <Controller control={control} name="discountType" render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger aria-label="Discount type" className="text-xs h-7 w-20"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="AMOUNT" className="text-xs">Flat</SelectItem>
                        <SelectItem value="PERCENT" className="text-xs">%</SelectItem>
                      </SelectContent>
                    </Select>
                  )} />
                </div>
              </div>
              <span className="text-destructive">
                -{formatINR(discountAmt, { currency: watchedCurrency })}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Taxable value</span>
              <span>{formatINR(totals.taxable, { currency: watchedCurrency })}</span>
            </div>
            {interState ? (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">IGST</span>
                <span>{formatINR(totalIgst, { currency: watchedCurrency })}</span>
              </div>
            ) : (
              <>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">CGST</span>
                  <span>{formatINR(totalCgst, { currency: watchedCurrency })}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">SGST</span>
                  <span>{formatINR(totalSgst, { currency: watchedCurrency })}</span>
                </div>
              </>
            )}
            <Separator />
            <div className="flex justify-between font-bold text-base">
              <span>Total ({watchedCurrency})</span>
              <span>{formatINR(grandTotal, { currency: watchedCurrency })}</span>
            </div>
            {grandTotal > 0 && (
              <div className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground italic">
                {amountInWords(grandTotal, watchedCurrency)}
              </div>
            )}
          </div>
        </SectionCard>

        <SectionCard icon={<StickyNote className="h-4 w-4" />} title="Notes & Terms">
          <div className="space-y-4">
            <Field label="Notes">
              <Textarea aria-label="Notes"
                {...register("notes")}
                placeholder="Any additional notes for the client…"
                rows={3}
                className="text-sm resize-none"
              />
            </Field>
            <Field label="Terms & Conditions">
              <Textarea aria-label="Terms and conditions"
                {...register("termsAndConditions")}
                placeholder="Payment terms, delivery details, validity period…"
                rows={4}
                className="text-sm resize-none"
              />
            </Field>
          </div>
        </SectionCard>

        <SectionCard icon={<PenLine className="h-4 w-4" />} title="Signature">
          <Field label="Authorised Signatory Name">
            <Input aria-label="Designation" {...register("signatureText")} placeholder="e.g. Director" className="text-sm max-w-xs" />
          </Field>
        </SectionCard>

        <div className="flex justify-end pb-8">
          <Button size="lg" className="gap-2 px-8" onClick={handleSubmit(onSubmit)} disabled={isPending || converted}>
            <Save className="h-4 w-4" />
            {isPending ? "Saving…" : "Save & Continue"}
          </Button>
        </div>
      </div>
    </div>
  );
}
