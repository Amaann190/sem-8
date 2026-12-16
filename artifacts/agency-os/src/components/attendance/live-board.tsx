import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Users } from "lucide-react";
import type { AttendanceRow } from "@/lib/attendance-utils";

/** Who is checked in right now (today's rows with an open regular or overtime shift). */
export function LiveBoard({ rows, loading }: { rows: (AttendanceRow & { id: string })[]; loading: boolean }) {
  return (
    <Card className="md:col-span-2 shadow-sm border border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Users className="h-4 w-4 text-primary" />
          Live Board — Team Status ({rows.length} checked in)
        </CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-24 rounded-full" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">No team members checked in currently.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {rows.map((r) => {
              const isOvertime = !!r.overtimeCheckInAt && !r.overtimeCheckOutAt;
              const isOnBreak = r.breakStatus === "ON_BREAK";
              return (
                <Badge key={r.id} variant="secondary" className="flex items-center gap-1.5 py-1.5 px-3">
                  <span className="font-semibold text-xs">{r.userName || "Employee"}</span>
                  {isOnBreak ? (
                    <Badge variant="outline" className="text-xs px-1.5 py-0 border-amber-300 text-amber-700 bg-amber-50 font-bold dark:bg-amber-950/30 dark:text-amber-300">
                      ☕ On Break
                    </Badge>
                  ) : isOvertime ? (
                    <Badge variant="outline" className="text-xs px-1.5 py-0 border-violet-300 text-violet-600 dark:text-violet-400 bg-violet-950/20 font-bold dark:border-violet-600 dark:text-violet-300">
                      🟣 Overtime
                    </Badge>
                  ) : r.isLate ? (
                    <Badge variant="destructive" className="text-xs px-1 py-0 scale-95 origin-center font-bold">
                      LATE
                    </Badge>
                  ) : (
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  )}
                </Badge>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
