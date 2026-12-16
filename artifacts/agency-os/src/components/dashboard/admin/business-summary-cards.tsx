import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Users, Briefcase, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AdminStats } from "../dashboard-types";

export function BusinessSummaryCards({ stats }: { stats: AdminStats }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
      {/* Active Clients */}
      <Card className="bg-card">
        <CardHeader className="pb-2.5">
          <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
            <Users className="h-4 w-4 text-emerald-500" /> Active Clients
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-heading text-foreground">
              {stats.businessSummary?.clients?.active ?? 0}
            </span>
            <span className="text-sm text-muted-foreground">active client partners</span>
          </div>
          <div className="mt-3.5 pt-3.5 border-t border-border/60 grid grid-cols-2 gap-2 text-xs">
            <div>
              <p className="text-muted-foreground">Total Registered</p>
              <p className="text-base font-bold mt-0.5">{stats.businessSummary?.clients?.total ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Added This Month</p>
              <p className="text-base font-bold text-emerald-500 mt-0.5">+{stats.businessSummary?.clients?.newThisMonth ?? 0}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Projects Summary */}
      <Card className="bg-card">
        <CardHeader className="pb-2.5">
          <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-indigo-500" /> Projects Pipeline
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-heading text-foreground">
              {stats.businessSummary?.projects?.running ?? 0}
            </span>
            <span className="text-sm text-muted-foreground">running projects</span>
          </div>
          <div className="mt-3.5 pt-3.5 border-t border-border/60 grid grid-cols-4 gap-1 text-[10px] text-center">
            <div>
              <p className="text-muted-foreground truncate">Total</p>
              <p className="text-sm font-bold mt-0.5">{stats.businessSummary?.projects?.total ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">Completed</p>
              <p className="text-sm font-bold text-slate-400 mt-0.5">{stats.businessSummary?.projects?.completed ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">New MTD</p>
              <p className="text-sm font-bold text-indigo-400 mt-0.5">{stats.businessSummary?.projects?.startedThisMonth ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">Overdue</p>
              <p className={cn("text-sm font-bold mt-0.5", (stats.businessSummary?.projects?.overdue ?? 0) > 0 ? "text-rose-500 font-extrabold" : "text-muted-foreground")}>
                {stats.businessSummary?.projects?.overdue ?? 0}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tasks Summary */}
      <Card className="bg-card">
        <CardHeader className="pb-2.5">
          <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-violet-500" /> Tasks Backlog
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-extrabold font-heading text-foreground">
              {stats.businessSummary?.tasks?.dueToday ?? 0}
            </span>
            <span className="text-sm text-muted-foreground">due today</span>
          </div>
          <div className="mt-3.5 pt-3.5 border-t border-border/60 grid grid-cols-6 gap-1 text-[10px] text-center">
            <div>
              <p className="text-muted-foreground truncate">Pending</p>
              <p className="text-sm font-bold mt-0.5">{stats.businessSummary?.tasks?.pending ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">In Progress</p>
              <p className="text-sm font-bold text-blue-500 mt-0.5">{stats.businessSummary?.tasks?.inProgress ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">In Review</p>
              <p className={cn("text-sm font-bold mt-0.5", ((stats.businessSummary?.tasks?.inReview ?? stats.tasksInReview?.length ?? 0) > 0 ? "text-amber-500 font-extrabold" : "text-muted-foreground"))}>
                {stats.businessSummary?.tasks?.inReview ?? stats.tasksInReview?.length ?? 0}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">Completed</p>
              <p className="text-sm font-bold text-emerald-500 mt-0.5">{stats.businessSummary?.tasks?.completed ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">Overdue</p>
              <p className={cn("text-sm font-bold mt-0.5", (stats.businessSummary?.tasks?.overdue ?? 0) > 0 ? "text-rose-500 font-extrabold animate-pulse" : "text-muted-foreground")}>
                {stats.businessSummary?.tasks?.overdue ?? 0}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground truncate">Total</p>
              <p className="text-sm font-bold mt-0.5">{stats.businessSummary?.tasks?.total ?? 0}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
