import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListAttendanceQueryKey, getListLeaveRequestsQueryKey, useListLeaveRequests } from "@workspace/api-client-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePromptText } from "@/components/common/confirm-dialog";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { addDaysToDateString, todayIST } from "@/lib/ist";

interface ApprovedLeave {
  id: string;
  userId: string;
  userName?: string | null;
  type: string;
  startDate: string;
  endDate: string;
  daysCharged?: number | null;
}

interface Unused {
  days: number;
  daysReturned: number;
  whole: boolean;
  /** Today is one of the leave days that end. */
  includesToday?: boolean;
}

const TYPE_LABEL: Record<string, string> = { CASUAL: "Casual Leave", SICK: "Sick Leave", EARNED: "Earned Leave", UNPAID: "Unpaid Leave" };
const day = (date: string, pattern = "dd MMM, yyyy") => format(new Date(`${date}T00:00:00`), pattern);
const count = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** What ending the leave gives back, in words. */
export function unusedText(unused: Unused, type: string): string {
  if (unused.days === 0) return `There is no working day left in this leave.${unused.daysReturned > 0 ? ` ${count(unused.daysReturned)} will go back to the leave balance.` : ""}`;
  if (type === "UNPAID") return `${count(unused.days)} of unpaid leave will be removed and counted as normal working days again.`;
  if (unused.daysReturned === 0) return `${count(unused.days)} of leave will be removed. Nothing goes back to the leave balance.`;
  return `${count(unused.daysReturned)} will go back to the leave balance.`;
}

/** What ending the leave does to today, and how to keep today as leave. */
export function todayText(leave: Pick<ApprovedLeave, "userName" | "endDate">, today: string): string {
  const keep = leave.endDate > today ? 'choose "Keep leave", then "Cut short" with today as the last day' : 'choose "Keep leave"';
  return `Today is included: unless ${leave.userName ?? "the employee"} checks in, today counts as absent, without pay. To keep today as leave, ${keep}.`;
}

/** Approved leave of other people that is not over yet, for those who approve leave: cancel it or end it earlier. */
export function ApprovedLeaves({ currentUserId }: { currentUserId?: string }) {
  const qc = useQueryClient();
  const promptText = usePromptText();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cutting, setCutting] = useState<ApprovedLeave | null>(null);
  const { data, isLoading, isError, error, refetch } = useListLeaveRequests(
    { status: "APPROVED" },
    { query: { queryKey: getListLeaveRequestsQueryKey({ status: "APPROVED" }) } },
  );
  const today = todayIST();
  const rows = ((data ?? []) as unknown as ApprovedLeave[])
    .filter((l) => l.userId !== currentUserId && l.endDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  /** Asks the server how many days go back, confirms, then ends the leave. */
  const end = async (leave: ApprovedLeave, lastDay?: string): Promise<boolean> => {
    if (busyId) return false;
    setBusyId(leave.id);
    // Whatever the server answers, the list may be out of date; only "Keep leave" changes nothing.
    let refresh = true;
    try {
      const unused = await apiJson<Unused>(`/api/leaves/${encodeURIComponent(leave.id)}/unused${lastDay ? `?lastDay=${lastDay}` : ""}`);
      if (unused.days === 0 && !unused.whole) {
        toast.info("There are no unused leave days to give back.");
        return false;
      }
      const reason = await promptText({
        title: lastDay ? `End ${leave.userName ?? "this"}'s leave on ${day(lastDay)}?` : `Cancel ${leave.userName ?? "this"}'s leave?`,
        description: [
          unusedText(unused, leave.type),
          unused.whole ? "" : "Leave days before that stay taken.",
          unused.includesToday ? todayText(leave, today) : "",
        ].filter(Boolean).join(" "),
        inputLabel: "Reason (optional)",
        inputPlaceholder: "Shown to the employee in the notification",
        confirmLabel: lastDay ? "Cut short" : "Cancel leave",
        cancelLabel: "Keep leave",
      });
      if (reason === null) {
        refresh = false;
        return false;
      }
      await apiJson(`/api/leaves/${encodeURIComponent(leave.id)}/${lastDay ? "cut-short" : "cancel"}`, { method: "POST", body: { ...(lastDay ? { lastDay } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) } });
      toast.success(lastDay ? "Leave cut short" : "Leave cancelled");
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Could not change the leave"));
      return false;
    } finally {
      setBusyId(null);
      if (refresh) for (const queryKey of [getListLeaveRequestsQueryKey(), getListAttendanceQueryKey(), ["leave-balance"]]) void qc.invalidateQueries({ queryKey });
    }
  };

  return (
    <Card className="shadow-sm border border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">Approved Leave</CardTitle>
        <CardDescription>Current and coming leave. Cancelling gives back the days that have not passed yet, today included.</CardDescription>
      </CardHeader>
      <CardContent>
        {isError && !data ? (
          <LoadErrorState title="Could not load approved leave" error={error} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">Nobody has current or coming leave.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Days</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="font-semibold">{l.userName ?? "Unknown"}</TableCell>
                  <TableCell>{TYPE_LABEL[l.type] ?? l.type}</TableCell>
                  <TableCell>{day(l.startDate, "dd MMM")} - {day(l.endDate)}</TableCell>
                  <TableCell>{l.daysCharged ?? "-"}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <div className="flex justify-end gap-1.5">
                      {l.startDate < l.endDate && (
                        <Button size="sm" variant="outline" className="h-8" disabled={busyId !== null} onClick={() => setCutting(l)}>Cut short</Button>
                      )}
                      <Button size="sm" variant="outline" className="h-8 text-destructive hover:text-destructive" disabled={busyId !== null} onClick={() => void end(l)}>Cancel leave</Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <Dialog open={cutting !== null} onOpenChange={(open) => { if (!open) setCutting(null); }}>
        <DialogContent>
          {cutting && (
            <CutShortForm
              key={cutting.id}
              leave={cutting}
              busy={busyId !== null}
              onCancel={() => setCutting(null)}
              onSubmit={async (lastDay) => { if (await end(cutting, lastDay)) setCutting(null); }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function CutShortForm({ leave, busy, onCancel, onSubmit }: { leave: ApprovedLeave; busy: boolean; onCancel: () => void; onSubmit: (lastDay: string) => void }) {
  const yesterday = addDaysToDateString(todayIST(), -1);
  const min = leave.startDate > yesterday ? leave.startDate : yesterday;
  const max = addDaysToDateString(leave.endDate, -1);
  const [lastDay, setLastDay] = useState("");
  const valid = lastDay >= min && lastDay <= max;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(lastDay);
      }}
    >
      <DialogHeader>
        <DialogTitle>Cut leave short</DialogTitle>
        <DialogDescription>{leave.userName ?? "This employee"} is on leave from {day(leave.startDate)} to {day(leave.endDate)}.</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="cut-last-day">New last day of leave</Label>
        <Input id="cut-last-day" type="date" min={min} max={max} value={lastDay} onChange={(e) => setLastDay(e.target.value)} aria-invalid={lastDay !== "" && !valid} />
        <p className="text-xs text-muted-foreground">From {day(min)} to {day(max)}.</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Back</Button>
        <Button type="submit" disabled={busy || !valid}>Continue</Button>
      </DialogFooter>
    </form>
  );
}
