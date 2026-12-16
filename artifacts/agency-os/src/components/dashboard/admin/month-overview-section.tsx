import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Calendar, Sparkles, Plus } from "lucide-react";
import type { AdminStats } from "../dashboard-types";
import { formatINR } from "@/lib/money";

export function MonthOverviewAndInsightsSection({ stats, navigate }: { stats: AdminStats; navigate: (path: string) => void }) {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      {/* This Month Overview */}
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Calendar className="h-4 w-4 text-primary" /> This Month Overview
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Projects Started</p>
            <p className="text-lg font-bold text-indigo-600 dark:text-indigo-400 mt-1">{stats.thisMonthOverview?.projectsCreated ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Projects Closed</p>
            <p className="text-lg font-bold text-emerald-700 dark:text-emerald-400 mt-1">{stats.thisMonthOverview?.projectsCompleted ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Clients Added</p>
            <p className="text-lg font-bold text-primary mt-1">{stats.thisMonthOverview?.clientsAdded ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Tasks Completed</p>
            <p className="text-lg font-bold text-violet-600 dark:text-violet-400 mt-1">{stats.thisMonthOverview?.tasksCompleted ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Invoices Raised</p>
            <p className="text-lg font-bold text-blue-600 dark:text-blue-400 mt-1">{stats.thisMonthOverview?.invoicesGenerated ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Quotes Created</p>
            <p className="text-lg font-bold text-pink-700 dark:text-pink-400 mt-1">{stats.thisMonthOverview?.quotationsGenerated ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">POs Issued</p>
            <p className="text-lg font-bold text-amber-700 dark:text-amber-400 mt-1">{stats.thisMonthOverview?.purchaseOrdersCreated ?? 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-muted/30 border border-border/50 text-center">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Collected MTD</p>
            <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 mt-2 truncate">{formatINR(stats.thisMonthOverview?.revenueCollected ?? 0, { decimals: 0 })}</p>
          </div>
        </CardContent>
      </Card>

      {/* Quick Insights & Actions */}
      <div className="space-y-6">
        {/* Insights Card */}
        <Card className="bg-gradient-to-br from-indigo-950/20 to-card border border-primary/10">
          <CardHeader className="pb-2.5">
            <CardTitle className="text-sm font-bold flex items-center gap-2 text-foreground uppercase tracking-wider">
              <Sparkles className="h-4 w-4 text-amber-400 animate-pulse" /> Agency Health Insights
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {stats.quickInsights?.length === 0 ? (
              <p className="text-xs text-muted-foreground">All systems stable. No pending highlights.</p>
            ) : (
              stats.quickInsights?.map((insight: string, idx: number) => (
                <div key={idx} className="flex gap-2.5 items-start bg-muted/20 p-2.5 rounded-lg border border-border/40 text-xs">
                  <span className="text-emerald-700 dark:text-emerald-400 font-bold shrink-0">✦</span>
                  <p className="text-foreground/90 font-medium leading-relaxed">{insight}</p>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Quick Actions Panel */}
        <Card className="bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Executive Launchpad
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <Button onClick={() => navigate("/clients")} variant="outline" className="h-20 flex flex-col gap-1.5 items-center justify-center p-2 text-center rounded-xl bg-muted/20 border border-border/50 hover:border-primary/40 scale-hover">
              <Plus className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
              <span className="text-xs font-bold">Add Client</span>
            </Button>
            <Button onClick={() => navigate("/projects")} variant="outline" className="h-20 flex flex-col gap-1.5 items-center justify-center p-2 text-center rounded-xl bg-muted/20 border border-border/50 hover:border-primary/40 scale-hover">
              <Plus className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span className="text-xs font-bold">New Project</span>
            </Button>
            <Button onClick={() => navigate("/invoices")} variant="outline" className="h-20 flex flex-col gap-1.5 items-center justify-center p-2 text-center rounded-xl bg-muted/20 border border-border/50 hover:border-primary/40 scale-hover">
              <Plus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span className="text-xs font-bold">Bill Invoice</span>
            </Button>
            <Button onClick={() => navigate("/quotations")} variant="outline" className="h-20 flex flex-col gap-1.5 items-center justify-center p-2 text-center rounded-xl bg-muted/20 border border-border/50 hover:border-primary/40 scale-hover">
              <Plus className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              <span className="text-xs font-bold">New Quote</span>
            </Button>
            <Button onClick={() => navigate("/tasks")} variant="outline" className="h-20 flex flex-col gap-1.5 items-center justify-center p-2 text-center rounded-xl bg-muted/20 border border-border/50 hover:border-primary/40 scale-hover col-span-2 sm:col-span-1">
              <Plus className="h-4 w-4 text-amber-700 dark:text-amber-400" />
              <span className="text-xs font-bold">Assign Task</span>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
