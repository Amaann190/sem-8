import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BarChart3, Layers } from "lucide-react";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { RANGE_OPTIONS } from "../dashboard-components";
import type { AdminStats, RevenuePoint } from "../dashboard-types";
import { formatINR } from "@/lib/money";

export function RevenueAndOperationsSection({
  chartRange,
  setChartRange,
  chartLoading,
  revenueChart,
  stats,
}: {
  chartRange: string;
  setChartRange: (r: string) => void;
  chartLoading: boolean;
  revenueChart?: { month: string; amount: number }[];
  stats: AdminStats;
}) {
  const hasRevenueData = revenueChart && revenueChart.some((d) => d.amount > 0);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
      {/* Revenue Trend */}
      <Card className="xl:col-span-2 bg-card">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <BarChart3 className="h-4 w-4 text-primary" /> Revenue Trend
            </CardTitle>
            <div className="flex gap-1 bg-muted/50 p-1 rounded-lg">
              {RANGE_OPTIONS.map((opt) => (
                <Button
                  key={opt.key}
                  size="sm"
                  variant={chartRange === opt.key ? "default" : "ghost"}
                  className="h-6 px-2.5 text-xs font-bold"
                  onClick={() => setChartRange(opt.key)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {chartLoading ? (
            <Skeleton className="h-48" />
          ) : !hasRevenueData ? (
            <div className="flex flex-col items-center justify-center h-48 text-muted-foreground bg-card/20 rounded-xl border border-dashed border-border">
              <BarChart3 className="h-10 w-10 mb-2 opacity-30 text-primary" />
              <p className="text-sm font-medium">No revenue data available</p>
              <p className="text-xs opacity-100 mt-0.5">Paid invoices will appear here once processed</p>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={revenueChart ?? []} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                <defs>
                  <linearGradient id="revenueGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="oklch(0.55 0.22 260)" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="oklch(0.55 0.22 260)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="month" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11 }} axisLine={false} tickLine={false}
                  tickFormatter={(v) => `₹${(v / 1000).toFixed(0)}k`} />
                <Tooltip
                  formatter={(value: number) => [formatINR(value, { decimals: 0 }), "Revenue"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, backgroundColor: "hsl(var(--card))", borderColor: "hsl(var(--border))" }}
                />
                <Area type="monotone" dataKey="amount" stroke="oklch(0.55 0.22 260)"
                  strokeWidth={2.5} fill="url(#revenueGrad)"
                  dot={{ fill: "oklch(0.55 0.22 260)", strokeWidth: 0, r: 4 }}
                  activeDot={{ r: 6, strokeWidth: 0 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      {/* Segmented Operational Analytics */}
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Layers className="h-4 w-4 text-primary" /> Operations Breakdown
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Invoice Breakdown */}
          <div className="space-y-1.5">
            <div className="flex justify-between items-center text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Invoices</span>
              <span className="text-foreground font-extrabold">{stats.invoiceAnalytics?.total ?? 0} total</span>
            </div>
            <div className="flex h-2.5 rounded-full overflow-hidden bg-muted">
              <div style={{ width: `${((stats.invoiceAnalytics?.paid ?? 0) / (stats.invoiceAnalytics?.total || 1)) * 100}%` }} className="bg-emerald-500" title="Paid" />
              <div style={{ width: `${((stats.invoiceAnalytics?.sent ?? 0) / (stats.invoiceAnalytics?.total || 1)) * 100}%` }} className="bg-blue-500" title="Sent" />
              <div style={{ width: `${((stats.invoiceAnalytics?.overdue ?? 0) / (stats.invoiceAnalytics?.total || 1)) * 100}%` }} className="bg-rose-500" title="Overdue" />
              <div style={{ width: `${((stats.invoiceAnalytics?.draft ?? 0) / (stats.invoiceAnalytics?.total || 1)) * 100}%` }} className="bg-slate-400" title="Draft" />
            </div>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground pt-0.5">
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Paid: {stats.invoiceAnalytics?.paid ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" /> Sent: {stats.invoiceAnalytics?.sent ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-rose-500" /> Overdue: {stats.invoiceAnalytics?.overdue ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> Draft: {stats.invoiceAnalytics?.draft ?? 0}</span>
            </div>
          </div>

          {/* Quotations Breakdown */}
          <div className="space-y-1.5 pt-2 border-t border-border/40">
            <div className="flex justify-between items-center text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Quotations</span>
              <span className="text-foreground font-extrabold">{stats.quotationAnalytics?.total ?? 0} total</span>
            </div>
            <div className="flex h-2.5 rounded-full overflow-hidden bg-muted">
              <div style={{ width: `${((stats.quotationAnalytics?.accepted ?? 0) / (stats.quotationAnalytics?.total || 1)) * 100}%` }} className="bg-emerald-500" title="Accepted" />
              <div style={{ width: `${((stats.quotationAnalytics?.sent ?? 0) / (stats.quotationAnalytics?.total || 1)) * 100}%` }} className="bg-indigo-500" title="Sent" />
              <div style={{ width: `${((stats.quotationAnalytics?.draft ?? 0) / (stats.quotationAnalytics?.total || 1)) * 100}%` }} className="bg-slate-400" title="Draft" />
              <div style={{ width: `${((stats.quotationAnalytics?.rejected ?? 0) / (stats.quotationAnalytics?.total || 1)) * 100}%` }} className="bg-rose-500" title="Rejected" />
            </div>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground pt-0.5">
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Accepted: {stats.quotationAnalytics?.accepted ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-500" /> Sent: {stats.quotationAnalytics?.sent ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> Draft: {stats.quotationAnalytics?.draft ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-rose-500" /> Rejected: {stats.quotationAnalytics?.rejected ?? 0}</span>
            </div>
          </div>

          {/* Purchase Orders Breakdown */}
          <div className="space-y-1.5 pt-2 border-t border-border/40">
            <div className="flex justify-between items-center text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <span>Purchase Orders</span>
              <span className="text-foreground font-extrabold">{stats.purchaseOrderAnalytics?.total ?? 0} total</span>
            </div>
            <div className="flex h-2.5 rounded-full overflow-hidden bg-muted">
              <div style={{ width: `${((stats.purchaseOrderAnalytics?.completed ?? 0) / (stats.purchaseOrderAnalytics?.total || 1)) * 100}%` }} className="bg-emerald-500" title="Completed" />
              <div style={{ width: `${((stats.purchaseOrderAnalytics?.approved ?? 0) / (stats.purchaseOrderAnalytics?.total || 1)) * 100}%` }} className="bg-amber-500" title="Approved" />
              <div style={{ width: `${((stats.purchaseOrderAnalytics?.ordered ?? 0) / (stats.purchaseOrderAnalytics?.total || 1)) * 100}%` }} className="bg-violet-500" title="Ordered" />
              <div style={{ width: `${((stats.purchaseOrderAnalytics?.pending ?? 0) / (stats.purchaseOrderAnalytics?.total || 1)) * 100}%` }} className="bg-slate-400" title="Pending" />
            </div>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground pt-0.5">
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Completed: {stats.purchaseOrderAnalytics?.completed ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" /> Approved: {stats.purchaseOrderAnalytics?.approved ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-violet-500" /> Ordered: {stats.purchaseOrderAnalytics?.ordered ?? 0}</span>
              <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> Pending: {stats.purchaseOrderAnalytics?.pending ?? 0}</span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
