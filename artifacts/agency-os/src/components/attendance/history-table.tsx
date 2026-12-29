import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle } from "lucide-react";
import { format } from "date-fns";
import { formatDateOnly } from "@/lib/utils";
import { formatDuration, istTime, netWorkingMs, overtimeMs, type AttendanceRow } from "@/lib/attendance-utils";

function StatusBadge({ status }: { status?: string | null }) {
  if (status === "ABSENT") {
    return (
      <Badge variant="outline" className="border-rose-200 text-rose-700 bg-rose-50 dark:bg-rose-950/20 dark:border-rose-900/50 dark:text-rose-400 font-semibold">
        Absent
      </Badge>
    );
  }
  if (status === "ON_LEAVE") {
    return (
      <Badge variant="outline" className="border-sky-200 text-sky-700 bg-sky-50 dark:bg-sky-950/20 dark:border-sky-900/50 dark:text-sky-400 font-semibold">
        On Leave
      </Badge>
    );
  }
  if (status === "HALF_DAY") {
    return (
      <Badge variant="outline" className="border-amber-200 text-amber-700 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900/50 dark:text-amber-400 font-semibold">
        Half Day
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-emerald-200 text-emerald-700 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900/50 dark:text-emerald-400 font-semibold">
      Present
    </Badge>
  );
}

export function AttendanceHistoryTable({
  rows,
  loading,
  isError,
  showEmployee,
  onCorrect,
  canCorrect,
}: {
  rows: (AttendanceRow & { id: string })[];
  loading: boolean;
  isError: boolean;
  showEmployee: boolean;
  /** Opens the correction dialog for a row; the button shows on the rows `canCorrect` accepts. */
  onCorrect?: (row: AttendanceRow & { id: string }) => void;
  canCorrect?: (row: AttendanceRow & { id: string }) => boolean;
}) {
  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }
  if (isError) {
    return <p className="text-sm text-destructive py-4 text-center">Could not load attendance logs. Please try again.</p>;
  }
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground py-4 text-center">No attendance logs found.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          {showEmployee && <TableHead>Employee Name</TableHead>}
          <TableHead>Check In</TableHead>
          <TableHead>Check Out</TableHead>
          <TableHead>Break Time</TableHead>
          <TableHead>Overtime</TableHead>
          <TableHead>Total Working Hours</TableHead>
          <TableHead className="text-right">Status</TableHead>
          {onCorrect && <TableHead className="text-right">Correction</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const totalMs = netWorkingMs(r) + overtimeMs(r);
          return (
            <TableRow key={r.id}>
              <TableCell className="font-medium whitespace-nowrap">
                {r.date ? format(new Date(`${r.date}T00:00:00`), "MMM dd, yyyy") : r.checkInAt ? formatDateOnly(r.checkInAt, "MMM dd, yyyy") : "—"}
              </TableCell>
              {showEmployee && <TableCell className="font-semibold text-foreground">{r.userName || "Unknown Employee"}</TableCell>}
              <TableCell>{r.checkInAt ? istTime(r.checkInAt) : "—"}</TableCell>
              <TableCell>{r.checkOutAt ? istTime(r.checkOutAt) : "—"}</TableCell>
              <TableCell>
                {(r.breakDurationMin || 0) > 0 ? (
                  <span className="text-amber-700 dark:text-amber-400 font-medium">{r.breakDurationMin} mins</span>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell>
                {r.overtimeCheckInAt ? (
                  <span className="text-violet-600 dark:text-violet-300 font-medium">
                    {istTime(r.overtimeCheckInAt)} – {r.overtimeCheckOutAt ? istTime(r.overtimeCheckOutAt) : "Working"}
                  </span>
                ) : (
                  "—"
                )}
              </TableCell>
              <TableCell className="font-medium">{totalMs > 0 ? formatDuration(totalMs) : "—"}</TableCell>
              <TableCell className="text-right">
                <div className="flex flex-col items-end gap-1">
                  <StatusBadge status={r.status} />
                  {r.isLate && r.status !== "ABSENT" && (
                    <span className="text-xs text-rose-600 dark:text-rose-400 font-semibold flex items-center gap-0.5">
                      <AlertTriangle className="h-2.5 w-2.5" /> Late
                    </span>
                  )}
                </div>
              </TableCell>
              {onCorrect && (
                <TableCell className="text-right">
                  {canCorrect?.(r) && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" aria-label={`Correct ${r.date}${showEmployee && r.userName ? ` for ${r.userName}` : ""}`} onClick={() => onCorrect(r)}>
                      Correct
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
