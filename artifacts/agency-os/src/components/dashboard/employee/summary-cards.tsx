import { CheckSquare, Clock, FileText, Umbrella } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { EmployeeTaskStats } from "./employee-task-stats";

const ATT_STATUS_MAP: Record<string, { label: string; cls: string }> = {
  PRESENT: { label: "Present", cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20" },
  LATE: { label: "Late", cls: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20" },
  HALF_DAY: { label: "Half Day", cls: "bg-amber-400/10 text-amber-700 dark:text-amber-400 border-amber-400/20" },
  ABSENT: { label: "Absent", cls: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20" },
  ON_LEAVE: { label: "On Leave", cls: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20" },
};

const CARD = "bg-card border border-border/60 cursor-pointer hover:border-primary/40 transition-colors";

export function AttendanceSummaryCard({
  status,
  isCheckedIn,
  checkIn,
  checkOut,
  onClick,
}: {
  status: string | null;
  isCheckedIn: boolean;
  checkIn: string;
  checkOut: string;
  onClick: () => void;
}) {
  const badge = status ? ATT_STATUS_MAP[status] : null;
  return (
    <Card className={CARD} onClick={onClick}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Clock className="h-4 w-4 text-primary" /> Attendance
          </div>
          {badge ? (
            <Badge variant="outline" className={cn("text-xs px-1.5 py-0.5 font-bold uppercase", badge.cls)}>
              {badge.label}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-xs px-1.5 py-0.5 text-muted-foreground">
              {isCheckedIn ? "Active" : "Not In"}
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg bg-muted/30 p-2">
            <p className="text-xs text-muted-foreground">In</p>
            <p className="font-bold text-foreground mt-0.5">{checkIn}</p>
          </div>
          <div className="rounded-lg bg-muted/30 p-2">
            <p className="text-xs text-muted-foreground">Out</p>
            <p className="font-bold text-foreground mt-0.5">{checkOut}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function TasksSummaryCard({ stats, onClick }: { stats: EmployeeTaskStats; onClick: () => void }) {
  return (
    <Card className={CARD} onClick={onClick}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <CheckSquare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" /> My Tasks
        </div>
        <div className="grid grid-cols-3 gap-x-1 gap-y-2 text-center text-xs">
          <div>
            <p className="text-xl font-bold text-foreground font-heading">{stats.approvedTasks}</p>
            <p className="text-xs text-muted-foreground">Approved</p>
          </div>
          <div>
            <p className="text-xl font-bold text-blue-600 dark:text-blue-400 font-heading">{stats.runningTasks}</p>
            <p className="text-xs text-muted-foreground">Running</p>
          </div>
          <div>
            <p className={cn("text-xl font-bold font-heading", stats.dueToday > 0 ? "text-amber-700 dark:text-amber-400" : "text-foreground")}>{stats.dueToday}</p>
            <p className="text-xs text-muted-foreground">Due Today</p>
          </div>
          <div>
            <p className={cn("text-xl font-bold font-heading", stats.overdueTasks > 0 ? "text-rose-600 dark:text-rose-400" : "text-foreground")}>{stats.overdueTasks}</p>
            <p className="text-xs text-muted-foreground">Overdue</p>
          </div>
          <div>
            <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400 font-heading">{stats.doneTasks}</p>
            <p className="text-xs text-muted-foreground">Complete</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function WorkReportsSummaryCard({
  pending,
  approved,
  needsChanges,
  onClick,
}: {
  pending: number;
  approved: number;
  needsChanges: number;
  onClick: () => void;
}) {
  return (
    <Card className={CARD} onClick={onClick}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <FileText className="h-4 w-4 text-emerald-700 dark:text-emerald-400" /> Work Reports
        </div>
        <div className="grid grid-cols-3 gap-1 text-center text-xs">
          <div>
            <p className="text-xl font-bold text-amber-700 dark:text-amber-400 font-heading">{pending}</p>
            <p className="text-xs text-muted-foreground">In Review</p>
          </div>
          <div>
            <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400 font-heading">{approved}</p>
            <p className="text-xs text-muted-foreground">Approved</p>
          </div>
          <div>
            <p className="text-xl font-bold text-rose-600 dark:text-rose-400 font-heading">{needsChanges}</p>
            <p className="text-xs text-muted-foreground">Needs Changes</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function LeaveSummaryCard({ pending, approved, onClick }: { pending: number; approved: number; onClick: () => void }) {
  return (
    <Card className={CARD} onClick={onClick}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Umbrella className="h-4 w-4 text-violet-600 dark:text-violet-400" /> Leave Status
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg bg-amber-500/10 p-2 text-center border border-amber-500/20">
            <p className="text-xl font-bold text-amber-700 dark:text-amber-400 font-heading">{pending}</p>
            <p className="text-xs text-amber-700 dark:text-amber-400 font-semibold">Pending</p>
          </div>
          <div className="rounded-lg bg-emerald-500/10 p-2 text-center border border-emerald-500/20">
            <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400 font-heading">{approved}</p>
            <p className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">Approved</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
