import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CheckCircle2 } from "lucide-react";
import { monthLabel } from "@/lib/month-labels";
import { formatDuration, summariseAttendance, type AttendanceRow } from "@/lib/attendance-utils";

export function MonthlySummary({ records, month, loading }: { records: AttendanceRow[]; month: string; loading: boolean }) {
  const s = summariseAttendance(records);
  return (
    <Card className="md:col-span-2 shadow-sm border border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-primary" />
          My Monthly Summary — {monthLabel(month)}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-lg" />)
          ) : (
            <>
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/50 p-4 text-center">
                <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-400">{s.presentDays}</p>
                <p className="text-xs text-emerald-600 dark:text-emerald-500 mt-0.5 font-medium">Present Days</p>
                {s.halfDays > 0 && (
                  <p className="text-[10px] text-emerald-600/80 dark:text-emerald-500/80">incl. {s.halfDays} half day{s.halfDays > 1 ? "s" : ""} at 0.5</p>
                )}
              </div>
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/20 border border-rose-100 dark:border-rose-900/50 p-4 text-center">
                <p className="text-2xl font-bold text-rose-700 dark:text-rose-400">{s.absent}</p>
                <p className="text-xs text-rose-600 dark:text-rose-500 mt-0.5 font-medium">Absent Days</p>
              </div>
              <div className="rounded-lg bg-sky-50 dark:bg-sky-950/20 border border-sky-100 dark:border-sky-900/50 p-4 text-center">
                <p className="text-2xl font-bold text-sky-700 dark:text-sky-400">{s.leave}</p>
                <p className="text-xs text-sky-600 dark:text-sky-500 mt-0.5 font-medium">On Leave</p>
              </div>
              <div className="rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/50 p-4 text-center">
                <p className="text-2xl font-bold text-amber-700 dark:text-amber-400">{s.late}</p>
                <p className="text-xs text-amber-600 dark:text-amber-500 mt-0.5 font-medium">Late Arrivals</p>
              </div>
              {s.workMs > 0 && (
                <div className="col-span-2 sm:col-span-4 rounded-lg bg-muted/40 border border-border p-3 text-center">
                  <p className="text-sm font-semibold text-foreground">
                    Total Hours Worked This Month: <span className="text-primary">{formatDuration(s.workMs)}</span>
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
