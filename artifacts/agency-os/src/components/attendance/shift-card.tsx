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
  getListLeaveRequestsQueryKey,
} from "@workspace/api-client-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Clock, CheckCircle2, Coffee, PlayCircle } from "lucide-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { istTime } from "@/lib/attendance-utils";

/** Set by the server while today is a day of approved leave and there is no check-in yet. */
interface LeaveToday {
  type: string;
  returnsToBalance: boolean;
  checkInCountsAs: string;
  /** Payroll of this month is finalized: the server refuses a check-in on a day of leave. */
  locked?: boolean;
  /** False when today is a holiday or a weekly day off: a half day then costs no pay. */
  workingDay?: boolean;
}

const leaveOf = (today: unknown) => (today as { leaveToday?: LeaveToday | null } | undefined)?.leaveToday ?? null;

const LOCKED_TEXT = "Payroll for this month is finalized, so you cannot check in on a day of leave. Ask a Super Admin to reopen the month.";

const LEAVE_NAMES: Record<string, string> = { CASUAL: "casual leave", SICK: "sick leave", EARNED: "earned leave", UNPAID: "unpaid leave" };

/** What checking in on a day of leave does, in words. */
export function leaveCheckInText(leave: LeaveToday): string {
  if (leave.locked) return LOCKED_TEXT;
  const half = leave.checkInCountsAs === "HALF_DAY";
  const day = leave.returnsToBalance ? "Checking in cancels today's leave and the day goes back to your balance."
    : half ? "Checking in cancels today's leave."
      : "Checking in cancels today's leave and today counts as worked.";
  if (!half) return day;
  if (leave.workingDay === false) return `${day} At this time of day it counts as a half day.`;
  return leave.type === "UNPAID"
    ? `${day} At this time of day it counts as a half day, so half of the day is paid.`
    : `${day} At this time of day it counts as a half day, so half a day's pay is deducted. If you stay on leave you lose no pay.`;
}

/** What the check-in did, for the message after it. */
function checkedInText(answer: { status?: string | null; returnedLeave?: { daysReturned: number } | null }): string {
  if (!answer.returnedLeave) return "Checked in successfully";
  const back = answer.returnedLeave.daysReturned > 0 ? " The day went back to your balance." : "";
  return `Checked in. Today is no longer leave and counts as ${answer.status === "HALF_DAY" ? "a half day" : "worked"}.${back}`;
}

/** Check in / out, break and overtime controls for the signed-in user's day. */
export function ShiftCard({ userName, systemRole }: { userName?: string; systemRole?: string | null }) {
  const qc = useQueryClient();
  const { data: todayStatus, isLoading: todayLoading, refetch: refetchToday } = useGetTodayAttendance();
  const [isBreakPending, setIsBreakPending] = useState(false);

  const confirmAction = useConfirm();
  const leaveToday = leaveOf(todayStatus);
  const [isLookingUp, setIsLookingUp] = useState(false);

  const refresh = (leaveChanged = false) => {
    if (leaveChanged || leaveToday) {
      qc.invalidateQueries({ queryKey: getListLeaveRequestsQueryKey() });
      qc.invalidateQueries({ queryKey: ["leave-balance"] });
    }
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

  const checkInMutation = useCheckIn({
    mutation: {
      onSuccess: (answer) => {
        const result = answer as Parameters<typeof checkedInText>[0];
        toast.success(checkedInText(result));
        refresh(Boolean(result.returnedLeave));
      },
      onError: (err: unknown) => {
        toast.error(errorMessage(err, "Failed to check in"));
        refresh();
      },
    },
  });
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

  const checkIn = async () => {
    if (isLookingUp) return;
    // The page may be open for hours: leave can be approved meanwhile, and after a set time the day is only a half day.
    setIsLookingUp(true);
    const fresh = await refetchToday();
    setIsLookingUp(false);
    if (fresh.isError || !fresh.data) {
      toast.error(errorMessage(fresh.error, "Could not check today's attendance. You are not checked in; please try again."));
      return;
    }
    if (fresh.data.checkedIn) {
      toast.info("You are already checked in today.");
      return;
    }
    const leave = leaveOf(fresh.data);
    if (leave?.locked) {
      toast.error(LOCKED_TEXT);
      return;
    }
    if (leave && !(await confirmAction({
      title: "Check in on a day of leave?",
      description: leaveCheckInText(leave),
      confirmLabel: "Check in",
      cancelLabel: "Stay on leave",
      destructive: false,
    }))) return;
    checkInMutation.mutate();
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
            {leaveToday && (
              <p className="rounded-md border border-sky-200 bg-sky-50 p-3 text-left text-xs text-sky-800 dark:border-sky-900/50 dark:bg-sky-950/20 dark:text-sky-300" data-testid="leave-today-note">
                <strong>Today is approved {LEAVE_NAMES[leaveToday.type] ?? "leave"}.</strong> {leaveCheckInText(leaveToday)}
              </p>
            )}
            <Button
              onClick={() => void checkIn()}
              disabled={isLookingUp || checkInMutation.isPending}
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
                  {todayStatus.checkInAt ? istTime(todayStatus.checkInAt) : "—"}
                </p>
                {todayStatus.checkOutAt && (
                  <p>
                    <strong>Check Out:</strong> {istTime(todayStatus.checkOutAt)}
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
                    <strong>Overtime Check In:</strong> {istTime(todayStatus.overtimeCheckInAt)}
                  </p>
                  {todayStatus.overtimeCheckOutAt && (
                    <p>
                      <strong>Overtime Check Out:</strong> {istTime(todayStatus.overtimeCheckOutAt)}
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
