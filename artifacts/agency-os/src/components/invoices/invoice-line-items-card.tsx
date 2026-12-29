import { Trash2, Plus, IndianRupee } from "lucide-react";
import { Controller } from "react-hook-form";
import type { Control, FieldArrayWithId, UseFieldArrayAppend, UseFieldArrayRemove, UseFormRegister } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatINR, formatNumber, amountInWords, type Totals } from "@/lib/money";
import { BuilderForm, LineItem } from "./invoice-helpers";

const GST_RATE_PRESETS = [0, 5, 12, 18, 28];

export function blankLine(): LineItem {
  return { description: "", hsnSac: "998361", taxPercent: 18, qty: 1, unitPrice: 0 };
}

export interface LineItemsCardProps {
  register: UseFormRegister<BuilderForm>;
  control: Control<BuilderForm>;
  fields: FieldArrayWithId<BuilderForm, "lineItems", "id">[];
  append: UseFieldArrayAppend<BuilderForm, "lineItems">;
  remove: UseFieldArrayRemove;
  totals: Totals;
  isIGST: boolean;
  linesLocked: boolean;
  currency: string;
  /** Currency symbol. */
  s: string;
  rateLabel: (half: boolean) => string;
}

/** Line items (every line is saved, previewed, printed and exported: no row limit), discount and the live totals preview. */
export function LineItemsCard({ register, control, fields, append, remove, totals, isIGST, linesLocked, currency, s, rateLabel }: LineItemsCardProps) {
  const discountAmt = totals.discount;
  const grandTotal = totals.total;
  return (
  <Card>
    <CardContent className="p-5">
      {linesLocked && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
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
                    <Input aria-label="Description"
                      {...register(`lineItems.${idx}.description`)}
                      placeholder="e.g. Social media management, May"
                      className="text-xs h-9 min-w-[200px]"
                    />
                  </td>
                  <td className="py-2.5 pr-2">
                    <Input aria-label="HSN or SAC code"
                      {...register(`lineItems.${idx}.hsnSac`)}
                      placeholder="998361"
                      className="text-xs h-9 font-mono"
                    />
                  </td>
                  <td className="py-2.5 pr-2">
                    <Input aria-label="Quantity"
                      type="number"
                      step="any"
                      min={0}
                      {...register(`lineItems.${idx}.qty`, { valueAsNumber: true })}
                      className="text-xs h-9 font-mono text-right"
                    />
                  </td>
                  <td className="py-2.5 pr-2">
                    <Input aria-label="Rate"
                      type="number"
                      step="any"
                      min={0}
                      placeholder="0.00"
                      {...register(`lineItems.${idx}.unitPrice`, { valueAsNumber: true })}
                      className="text-xs h-9 font-mono text-right font-medium"
                    />
                  </td>
                  <td className="py-2.5 pr-2">
                    <Input aria-label="Tax percent"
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
                    <td className="py-2.5 pr-2 text-right text-xs font-mono text-info font-medium">
                      {formatNumber(calc?.igst ?? 0)}
                    </td>
                  ) : (
                    <>
                      <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-700 dark:text-emerald-400 font-medium">
                        {formatNumber(calc?.cgst ?? 0)}
                      </td>
                      <td className="py-2.5 pr-2 text-right text-xs font-mono text-emerald-700 dark:text-emerald-400 font-medium">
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
                          aria-label="Remove item"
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
          <Label htmlFor="invoice-discount" className="text-xs text-muted-foreground shrink-0">Discount (Optional):</Label>
          <Input id="invoice-discount"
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
                <SelectTrigger aria-label="Discount type" className="w-28 h-8 text-xs"><SelectValue /></SelectTrigger>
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
            <div className="flex justify-between items-center text-xs text-info">
              <span>Integrated Tax (IGST{rateLabel(false)})</span>
              <span className="font-mono font-medium">{formatINR(totals.igst, { currency })}</span>
            </div>
          ) : (
            <>
              <div className="flex justify-between items-center text-xs text-emerald-700 dark:text-emerald-400">
                <span>Central Tax (CGST{rateLabel(true)})</span>
                <span className="font-mono font-medium">{formatINR(totals.cgst, { currency })}</span>
              </div>
              <div className="flex justify-between items-center text-xs text-emerald-700 dark:text-emerald-400">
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
  );
}
