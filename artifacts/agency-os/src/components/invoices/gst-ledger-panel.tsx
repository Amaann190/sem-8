import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Landmark, Info } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiJson } from "@/lib/api-fetch";
import { formatINR, pluralize } from "@/lib/money";
import {
  describePeriod, financialQuarterOf, financialYearStart, fyLabel, quarterLabel, quarterParam,
} from "@/lib/gst-period";
import { format } from "date-fns";

interface Head { cgst: number; sgst: number; igst: number; total: number; taxable: number; count: number }
interface GstSummary {
  period: string;
  from: string;
  to: string;
  output: Head;
  itc: Head;
  net: { cgst: number; sgst: number; igst: number; total: number };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * GST output / ITC / net for a chosen period (month or Indian financial-year quarter),
 * from GET /api/gst/summary?period=.
 */
export function GstLedgerPanel() {
  const today = useMemo(() => new Date(), []);
  const currentFy = financialYearStart(today);
  const [mode, setMode] = useState<"month" | "quarter">("month");
  const [month, setMonth] = useState(format(today, "yyyy-MM"));
  const [fy, setFy] = useState(currentFy);
  const [quarter, setQuarter] = useState(financialQuarterOf(today));

  const period = mode === "month" ? month : quarterParam(fy, quarter);
  const periodValid = mode === "quarter" || MONTH_RE.test(month);

  const { data, isLoading, error } = useQuery<GstSummary>({
    queryKey: ["gst-summary", period],
    enabled: periodValid,
    queryFn: () => apiJson<GstSummary>(`/api/gst/summary?period=${encodeURIComponent(period)}`),
  });

  const fyOptions = [currentFy, currentFy - 1, currentFy - 2, currentFy - 3];
  const money = (n: number | undefined) => formatINR(n ?? 0);

  const heads: Array<{ key: "cgst" | "sgst" | "igst"; label: string }> = [
    { key: "cgst", label: "CGST" },
    { key: "sgst", label: "SGST" },
    { key: "igst", label: "IGST" },
  ];

  return (
    <Card className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white border-0 shadow-md">
      <CardContent className="p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-white/10 flex-wrap gap-3">
          <div className="flex items-center gap-2">
            <Landmark className="h-5 w-5 text-indigo-400" />
            <span className="font-semibold text-sm tracking-wide uppercase text-indigo-200">GST Ledger: Output, ITC and Net</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap text-foreground">
            <Select value={mode} onValueChange={(v) => setMode((v as "month" | "quarter") ?? "month")}>
              <SelectTrigger className="h-8 w-28 text-xs bg-background" aria-label="Period type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="month">Month</SelectItem>
                <SelectItem value="quarter">Quarter</SelectItem>
              </SelectContent>
            </Select>

            {mode === "month" ? (
              <input
                type="month"
                aria-label="GST month"
                value={month}
                onChange={(e) => { if (MONTH_RE.test(e.target.value)) setMonth(e.target.value); }}
                className="h-8 rounded-md bg-background px-2 text-xs font-semibold"
              />
            ) : (
              <>
                <Select value={String(fy)} onValueChange={(v) => setFy(Number(v) || currentFy)}>
                  <SelectTrigger className="h-8 w-36 text-xs bg-background" aria-label="Financial year"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {fyOptions.map((y) => <SelectItem key={y} value={String(y)}>{fyLabel(y)}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={String(quarter)} onValueChange={(v) => setQuarter(Number(v) || 1)}>
                  <SelectTrigger className="h-8 w-52 text-xs bg-background" aria-label="Quarter"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 2, 3, 4].map((q) => (
                      <SelectItem key={q} value={String(q)}>
                        {`${quarterLabel(fy, q)} (${["Apr-Jun", "Jul-Sep", "Oct-Dec", "Jan-Mar"][q - 1]})`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
          </div>
        </div>

        <p className="text-xs text-indigo-200">
          {describePeriod(data?.period ?? period)}
          {data && <span className="text-indigo-300"> ({data.from} to {data.to})</span>}
        </p>

        {isLoading ? (
          <Skeleton className="h-40 rounded-lg bg-white/10" />
        ) : error ? (
          <p className="text-sm text-rose-300">{(error as Error).message}</p>
        ) : data ? (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-lg bg-white/5 p-3">
                <p className="text-xs text-indigo-200 uppercase tracking-wide">Output GST (sales)</p>
                <p className="text-xl font-bold font-mono mt-1">{money(data.output.total)}</p>
                <p className="text-xs text-indigo-300 mt-0.5">
                  Taxable {money(data.output.taxable)} | {pluralize(data.output.count, "invoice")}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 p-3">
                <p className="text-xs text-indigo-200 uppercase tracking-wide">Input tax credit (ITC)</p>
                <p className="text-xl font-bold font-mono mt-1 text-emerald-400">{money(data.itc.total)}</p>
                <p className="text-xs text-emerald-300 mt-0.5">
                  Taxable {money(data.itc.taxable)} | {pluralize(data.itc.count, "purchase order")}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 p-3">
                <p className="text-xs text-indigo-200 uppercase tracking-wide">Net GST {data.net.total < 0 ? "(credit carried forward)" : "payable"}</p>
                <p className={`text-xl font-bold font-mono mt-1 ${data.net.total < 0 ? "text-emerald-400" : "text-amber-300"}`}>{money(data.net.total)}</p>
                <p className="text-xs text-indigo-300 mt-0.5">Output minus ITC</p>
              </div>
            </div>

            <div className="rounded-lg bg-white/95 text-slate-900 overflow-hidden">
              <Table className="text-xs [&_th]:text-inherit [&_tr]:hover:bg-slate-100 dark:[&_tr]:hover:bg-slate-100">
                <TableHeader>
                  <TableRow>
                    <TableHead>Head</TableHead>
                    <TableHead className="text-right">Output GST</TableHead>
                    <TableHead className="text-right">ITC</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {heads.map((h) => (
                    <TableRow key={h.key}>
                      <TableCell className="font-semibold">{h.label}</TableCell>
                      <TableCell className="text-right font-mono">{money(data.output[h.key])}</TableCell>
                      <TableCell className="text-right font-mono">{money(data.itc[h.key])}</TableCell>
                      <TableCell className="text-right font-mono font-semibold">{money(data.net[h.key])}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-slate-100 font-bold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right font-mono">{money(data.output.total)}</TableCell>
                    <TableCell className="text-right font-mono">{money(data.itc.total)}</TableCell>
                    <TableCell className="text-right font-mono">{money(data.net.total)}</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="text-slate-600">Taxable value</TableCell>
                    <TableCell className="text-right font-mono">{money(data.output.taxable)}</TableCell>
                    <TableCell className="text-right font-mono">{money(data.itc.taxable)}</TableCell>
                    <TableCell />
                  </TableRow>
                  <TableRow>
                    <TableCell className="text-slate-600">Documents</TableCell>
                    <TableCell className="text-right font-mono">{pluralize(data.output.count, "invoice")}</TableCell>
                    <TableCell className="text-right font-mono">{pluralize(data.itc.count, "purchase order")}</TableCell>
                    <TableCell />
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          </>
        ) : null}

        <p className="flex items-start gap-1.5 text-xs text-indigo-300">
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <span>
            Draft and cancelled invoices are excluded from output GST. Input credit counts only purchase orders marked
            received and ITC-eligible; unreceived purchase orders are excluded. Invoices are counted by invoice date.
          </span>
        </p>
      </CardContent>
    </Card>
  );
}
