import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Check, X, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePromptText } from "@/components/common/confirm-dialog";
import { apiJson } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";

interface OvertimeRow {
  id: string;
  userId: string;
  userName: string;
  date: string;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  overtimeCheckInAt: string | null;
  overtimeCheckOutAt: string | null;
  overtimeHours: number;
  payableHoursCap: number;
  cappedHours: number;
  status: "PENDING" | "APPROVED" | "REJECTED" | null;
  approvedMin: number | null;
  reviewNote: string | null;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const STATUS_STYLE: Record<string, string> = {
  PENDING: "border-amber-200 text-amber-700 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900/50 dark:text-amber-400",
  APPROVED: "border-emerald-200 text-emerald-700 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900/50 dark:text-emerald-400",
  REJECTED: "border-rose-200 text-rose-700 bg-rose-50 dark:bg-rose-950/20 dark:border-rose-900/50 dark:text-rose-400",
};

const hoursLabel = (h: number) => `${(Math.round(h * 100) / 100).toFixed(2)} h`;

/**
 * Overtime requests with status and month filters.
 * Whether the viewer may approve or reject is asked of the server (GET /api/attendance/overtime/access), which
 * runs the very same rule as the approve / reject endpoints, so the buttons show for exactly the people the
 * server will accept. Approvers see everyone's rows; the server still refuses acting on your own row and the
 * buttons are hidden for it. Everyone else sees only their own rows.
 */
export function OvertimePanel({
  currentUserId,
  title = "Overtime",
  month: controlledMonth,
  onMonthChange,
}: {
  currentUserId?: string;
  title?: string;
  /** Payroll passes its selected month so both tabs show the same one. */
  month?: string;
  onMonthChange?: (month: string) => void;
}) {
  const qc = useQueryClient();
  const promptText = usePromptText();
  const [ownMonth, setOwnMonth] = useState(currentMonthIST);
  const month = controlledMonth ?? ownMonth;
  const access = useQuery<{ canApprove: boolean }>({
    queryKey: ["attendance-overtime-access"],
    queryFn: () => apiJson<{ canApprove: boolean }>("/api/attendance/overtime/access"),
    staleTime: 5 * 60 * 1000,
  });
  const canReview = access.data?.canApprove === true;
  const [statusChoice, setStatus] = useState<string | null>(null);
  // Approvers start on the pending queue, everyone else on all of their own requests.
  const status = statusChoice ?? (canReview ? "PENDING" : "ALL");
  const monthValid = MONTH_RE.test(month);

  const queryKey = ["attendance-overtime", month, status];
  const { data, isLoading, error } = useQuery<OvertimeRow[]>({
    queryKey,
    enabled: monthValid && !access.isLoading,
    queryFn: () => {
      const params = new URLSearchParams({ month });
      if (status !== "ALL") params.set("status", status);
      return apiJson<OvertimeRow[]>(`/api/attendance/overtime?${params.toString()}`);
    },
  });

  const review = useMutation({
    mutationFn: ({ id, decision, reason }: { id: string; decision: "approve" | "reject"; reason?: string }) =>
      apiJson(`/api/attendance/overtime/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: reason ? { reason } : {} }),
    onSuccess: (_d, vars) => {
      toast.success(vars.decision === "approve" ? "Overtime approved" : "Overtime rejected");
      qc.invalidateQueries({ queryKey: ["attendance-overtime"] });
      qc.invalidateQueries({ queryKey: ["payroll-summary"] });
    },
    // The server message covers "already reviewed", "own overtime" and "payroll finalized".
    onError: (err: Error) => toast.error(err.message || "Could not update the overtime request"),
  });

  const reject = async (row: OvertimeRow) => {
    const reason = await promptText({
      title: `Reject overtime for ${row.userName} on ${row.date}?`,
      description: "The hours will not be paid. The employee sees this reason.",
      inputLabel: "Reason",
      inputPlaceholder: "Why is this overtime rejected?",
      required: true,
      confirmLabel: "Reject",
    });
    if (reason === null) return;
    review.mutate({ id: row.id, decision: "reject", reason });
  };

  const rows = data ?? [];
  const showActions = canReview;

  return (
    <Card className="shadow-sm border border-border">
      <CardHeader className="pb-3 flex flex-row items-center justify-between flex-wrap gap-2">
        <div>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Timer className="h-4 w-4 text-violet-600 dark:text-violet-400" /> {title}
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-0.5">
            {canReview
              ? "Overtime is paid only after a manager approves it (1.5x hourly rate, up to 4 hours a day)."
              : "Your overtime requests and their approval status. Only approved overtime is paid."}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="month"
            aria-label="Overtime month"
            value={month}
            onChange={(e) => {
              if (!onMonthChange) setOwnMonth(e.target.value);
              else if (MONTH_RE.test(e.target.value)) onMonthChange(e.target.value);
            }}
            className="h-8 rounded-md border border-border bg-background px-2 text-xs font-semibold"
          />
          <Select value={status} onValueChange={(v) => setStatus(v ?? "ALL")}>
            <SelectTrigger aria-label="Status" className="h-8 text-xs w-36 bg-background"><SelectValue placeholder="Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All statuses</SelectItem>
              <SelectItem value="PENDING">Pending</SelectItem>
              <SelectItem value="APPROVED">Approved</SelectItem>
              <SelectItem value="REJECTED">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {!monthValid ? (
          <p className="text-sm text-muted-foreground py-4 text-center">Pick a month to see overtime.</p>
        ) : isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : error ? (
          <p className="text-sm text-destructive py-4 text-center">{(error as Error).message}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No overtime requests for this filter.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                {canReview && <TableHead>Employee</TableHead>}
                <TableHead>Overtime window</TableHead>
                <TableHead className="text-right">Claimed</TableHead>
                <TableHead className="text-right">Payable (max {rows[0]?.payableHoursCap ?? 4} h/day)</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Note</TableHead>
                {showActions && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const own = r.userId === currentUserId;
                const st = r.status ?? "PENDING";
                const payable = st === "APPROVED" && r.approvedMin != null
                  ? Math.min(r.approvedMin / 60, r.cappedHours)
                  : st === "REJECTED" ? 0 : r.cappedHours;
                return (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap font-medium">
                      {format(new Date(`${r.date}T00:00:00`), "MMM dd, yyyy")}
                    </TableCell>
                    {canReview && <TableCell className="font-semibold">{r.userName}{own && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}</TableCell>}
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {r.overtimeCheckInAt
                        ? `${format(new Date(r.overtimeCheckInAt), "HH:mm")} - ${r.overtimeCheckOutAt ? format(new Date(r.overtimeCheckOutAt), "HH:mm") : "working"}`
                        : r.checkInAt && r.checkOutAt
                          ? `Shift ${format(new Date(r.checkInAt), "HH:mm")} - ${format(new Date(r.checkOutAt), "HH:mm")}`
                          : "After regular check-out"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">{hoursLabel(r.overtimeHours)}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{hoursLabel(payable)}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`font-semibold ${STATUS_STYLE[st] ?? ""}`}>
                        {st === "PENDING" ? "Pending" : st === "APPROVED" ? "Approved" : "Rejected"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-48 truncate" title={r.reviewNote ?? undefined}>
                      {r.reviewNote || "-"}
                    </TableCell>
                    {showActions && (
                      <TableCell className="text-right whitespace-nowrap">
                        {st === "PENDING" && !own ? (
                          <div className="flex justify-end gap-1.5">
                            <Button
                              size="sm" variant="outline"
                              className="h-7 gap-1 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                              disabled={review.isPending}
                              onClick={() => review.mutate({ id: r.id, decision: "approve" })}
                            >
                              <Check className="h-3.5 w-3.5" /> Approve
                            </Button>
                            <Button
                              size="sm" variant="outline"
                              className="h-7 gap-1 text-xs border-rose-300 text-rose-700 hover:bg-rose-50"
                              disabled={review.isPending}
                              onClick={() => reject(r)}
                            >
                              <X className="h-3.5 w-3.5" /> Reject
                            </Button>
                          </div>
                        ) : own && st === "PENDING" ? (
                          <span className="text-xs text-muted-foreground">Needs another manager</span>
                        ) : null}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
