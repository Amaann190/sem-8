import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetTodayAttendance,
  useCheckIn,
  useCheckOut,
  useOvertimeCheckIn,
  useOvertimeCheckOut,
  getGetTodayAttendanceQueryKey,
  getListAttendanceQueryKey,
} from "@workspace/api-client-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Clock, CheckCircle2, Coffee, PlayCircle } from "lucide-react";
import { apiJson, errorMessage } from "@/lib/api-fetch";

/** Check in / out, break and overtime controls for the signed-in user's day. */
export function ShiftCard({ userName, systemRole }: { userName?: string; systemRole?: string | null }) {
  const qc = useQueryClient();
  const { data: todayStatus, isLoading: todayLoading } = useGetTodayAttendance();
  const [isBreakPending, setIsBreakPending] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: getGetTodayAttendanceQueryKey() });
    qc.invalidateQueries({ queryKey: getListAttendanceQueryKey() });
  };
  const mutationOpts = (success: string, failure: string) => ({
    mutation: {
      onSuccess: () => {
        toast.success(success);
        refresh();
      },
      onError: (err: unknown) => toast.error(errorMessage(err, failure)),
    },
  });

  const checkInMutation = useCheckIn(mutationOpts("Checked in successfully", "Failed to check in"));
  const checkOutMutation = useCheckOut(mutationOpts("Checked out successfully", "Failed to check out"));
  const overtimeCheckInMutation = useOvertimeCheckIn(mutationOpts("Overtime started successfully", "Failed to start overtime"));
  const overtimeCheckOutMutation = useOvertimeCheckOut(mutationOpts("Overtime completed successfully", "Failed to complete overtime"));

  const breakAction = async (path: string, success: string, failure: string) => {
    if (isBreakPending) return;
    setIsBreakPending(true);
    try {
      await apiJson(path, { method: "POST" });
      toast.success(success);
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, failure));
    } finally {
      setIsBreakPending(false);
    }
  };

  const onBreak = todayStatus?.breakStatus === "ON_BREAK";

  return (
    <Card className="md:col-span-1 shadow-sm border border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Clock className="h-4 w-4 text-primary" />
          Daily Shift & Breaks
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {todayLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !todayStatus?.checkedIn ? (
          <div className="space-y-4 text-center py-4">
            <p className="text-sm text-muted-foreground">
              Hello <strong>{userName}</strong>, you are not checked in for today.
            </p>
            <Button
              onClick={() => checkInMutation.mutate()}
              disabled={checkInMutation.isPending}
              className="w-full btn-micro-anim"
              data-testid="check-in-btn"
            >
              {checkInMutation.isPending ? "Checking in..." : "Check In Now"}
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="text-xs font-medium text-muted-foreground flex items-center justify-between border-b pb-2">
              <span>Logged in as: <strong>{userName}</strong></span>
              <Badge variant="outline" className="text-xs">{systemRole || "EMPLOYEE"}</Badge>
            </div>

            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/50 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-semibold text-sm">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                  <span>Shift Status</span>
                </div>
                {todayStatus.checkOutAt ? (
                  <Badge variant="secondary" className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300 text-xs">
                    Completed
                  </Badge>
                ) : onBreak ? (
                  <Badge variant="secondary" className="bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 text-xs animate-pulse">
                    ☕ On Break
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300 text-xs animate-pulse">
                    Active Working
                  </Badge>
                )}
              </div>
              <div className="text-xs text-emerald-700 dark:text-emerald-400 space-y-1">
                <p>
                  <strong>Check In:</strong>{" "}
                  {todayStatus.checkInAt ? format(new Date(todayStatus.checkInAt), "p") : "—"}
                </p>
                {todayStatus.checkOutAt && (
                  <p>
                    <strong>Check Out:</strong> {format(new Date(todayStatus.checkOutAt), "p")}
                  </p>
                )}
                {(todayStatus.breakDurationMin ?? 0) > 0 && (
                  <p className="text-amber-700 dark:text-amber-400">
                    <strong>Total Break:</strong> {todayStatus.breakDurationMin} mins
                  </p>
                )}
              </div>
            </div>

            {!todayStatus.checkOutAt && (
              <div className="space-y-2 pt-1 border-t border-border">
                <p className="text-xs text-muted-foreground font-medium">Break Management</p>
                {onBreak ? (
                  <Button
                    variant="default"
                    onClick={() => breakAction("/api/attendance/end-break", "Break ended! Back to work", "Failed to end break")}
                    disabled={isBreakPending}
                    className="w-full bg-amber-700 hover:bg-amber-800 text-white gap-2 btn-micro-anim"
                  >
                    <PlayCircle className="h-4 w-4" /> End Break
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => breakAction("/api/attendance/start-break", "Break started ☕", "Failed to start break")}
                    disabled={isBreakPending}
                    className="w-full border-amber-500 text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/30 gap-2 btn-micro-anim"
                  >
                    <Coffee className="h-4 w-4" /> Start Break
                  </Button>
                )}
              </div>
            )}

            {todayStatus.overtimeCheckInAt && (
              <div className="rounded-lg bg-violet-50 dark:bg-violet-950/20 border border-violet-100 dark:border-violet-900/50 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-violet-800 dark:text-violet-300 font-semibold text-sm">
                    <span className="h-2 w-2 rounded-full bg-violet-500 animate-pulse" />
                    <span>Overtime Shift</span>
                  </div>
                  {todayStatus.overtimeCheckOutAt ? (
                    <Badge variant="secondary" className="bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-300 text-xs">
                      Completed
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="bg-violet-500 text-white dark:bg-violet-600 text-xs animate-pulse">
                      🟣 Overtime
                    </Badge>
                  )}
                </div>
                <div className="text-xs text-violet-700 dark:text-violet-400 space-y-1">
                  <p>
                    <strong>Overtime Check In:</strong> {format(new Date(todayStatus.overtimeCheckInAt), "p")}
                  </p>
                  {todayStatus.overtimeCheckOutAt && (
                    <p>
                      <strong>Overtime Check Out:</strong> {format(new Date(todayStatus.overtimeCheckOutAt), "p")}
                    </p>
                  )}
                </div>
              </div>
            )}

            {!todayStatus.checkOutAt ? (
              <Button
                variant="outline"
                onClick={() => checkOutMutation.mutate()}
                disabled={checkOutMutation.isPending || onBreak}
                className="w-full btn-micro-anim text-destructive hover:text-destructive hover:bg-destructive/10"
                data-testid="check-out-btn"
              >
                {checkOutMutation.isPending ? "Checking out..." : "Check Out Shift"}
              </Button>
            ) : !todayStatus.overtimeCheckInAt ? (
              <div className="space-y-2 pt-2 border-t border-border">
                <p className="text-xs text-muted-foreground text-center">Regular shift completed. Start overtime?</p>
                <Button
                  variant="default"
                  onClick={() => overtimeCheckInMutation.mutate()}
                  disabled={overtimeCheckInMutation.isPending}
                  className="w-full btn-micro-anim bg-violet-600 hover:bg-violet-700 text-white dark:bg-violet-700 dark:hover:bg-violet-600"
                  data-testid="overtime-check-in-btn"
                >
                  {overtimeCheckInMutation.isPending ? "Starting Overtime..." : "Overtime Check In"}
                </Button>
              </div>
            ) : !todayStatus.overtimeCheckOutAt ? (
              <Button
                variant="outline"
                onClick={() => overtimeCheckOutMutation.mutate()}
                disabled={overtimeCheckOutMutation.isPending}
                className="w-full btn-micro-anim border-violet-500 text-violet-600 dark:text-violet-400 hover:bg-violet-950/20 dark:border-violet-600 dark:text-violet-300 dark:hover:bg-violet-900/20"
                data-testid="overtime-check-out-btn"
              >
                {overtimeCheckOutMutation.isPending ? "Ending Overtime..." : "Overtime Check Out"}
              </Button>
            ) : (
              <div className="pt-2 text-center text-xs text-muted-foreground border-t border-border">
                🎉 Attendance completed for today!
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
