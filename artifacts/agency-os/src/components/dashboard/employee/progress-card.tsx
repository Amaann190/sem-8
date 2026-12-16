import { AlertTriangle, CheckCircle2, Timer, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { EmployeeTaskStats } from "./employee-task-stats";

export function ProgressCard({ stats, inProgressCount }: { stats: EmployeeTaskStats; inProgressCount: number }) {
  const { progressPct, doneTasks, totalTasks, overdueTasks, dueToday } = stats;
  return (
    <Card className="bg-card">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-primary" /> My Progress
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-col items-center gap-3 py-2">
          <div className="relative flex items-center justify-center h-24 w-24">
            <svg viewBox="0 0 36 36" className="h-24 w-24 -rotate-90">
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="hsl(var(--muted))" strokeWidth="3" />
              <circle
                cx="18"
                cy="18"
                r="15.9"
                fill="none"
                stroke="hsl(var(--primary))"
                strokeWidth="3"
                strokeDasharray={`${progressPct} ${100 - progressPct}`}
                strokeLinecap="round"
                className="transition-all duration-500"
              />
            </svg>
            <div className="absolute text-center">
              <p className="text-2xl font-bold font-heading leading-none">{progressPct}%</p>
              <p className="text-xs text-muted-foreground mt-0.5">Done</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground text-center">
            {doneTasks} of {totalTasks} tasks completed
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <CheckCircle2 className="h-3 w-3 text-emerald-700 dark:text-emerald-400" /> Completed
            </span>
            <span className="font-bold text-emerald-700 dark:text-emerald-400">{doneTasks}</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Timer className="h-3 w-3 text-indigo-600 dark:text-indigo-400" /> In Progress
            </span>
            <span className="font-bold text-indigo-600 dark:text-indigo-400">{inProgressCount}</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" /> Overdue
            </span>
            <span className={cn("font-bold", overdueTasks > 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{overdueTasks}</span>
          </div>
          {dueToday > 0 && (
            <div className="mt-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-center">
              <p className="text-xs font-bold text-amber-700 dark:text-amber-400">
                ⚡ {dueToday} task{dueToday !== 1 ? "s" : ""} due today
              </p>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
