import { useConfirm, usePromptText } from "@/components/common/confirm-dialog";
import { serverMessage } from "@/lib/server-error";
import { useState, useCallback, useEffect } from "react";
import { useSearch } from "wouter";
import {
  useListLeaveRequests,
  useCreateLeaveRequest,
  useApproveLeaveRequest,
  useRejectLeaveRequest,
  getListLeaveRequestsQueryKey,
} from "@workspace/api-client-react";
import type { LeaveRequestInput } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/App";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { ApprovedLeaves } from "@/components/leaves/approved-leaves";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Calendar, Plus, Check, X, User } from "lucide-react";
import { format, differenceInCalendarDays } from "date-fns";
import { useForm, Controller } from "react-hook-form";
import { LoadErrorState } from "@/components/dashboard/load-error-state";

/** The API rejects ranges longer than this (routes/leaves.ts MAX_LEAVE_RANGE_DAYS). */
const MAX_LEAVE_RANGE_DAYS = 60;

interface LeaveBalance {
  canApprove: boolean;
  casualTotal: number;
  casualUsed: number;
  sickTotal: number;
  sickUsed: number;
  earnedTotal: number;
  earnedUsed: number;
}

/** "YYYY-MM-DD" as a local calendar day (no UTC shift when formatting). */
function parseDay(value: string): Date {
  const [y, m, d] = String(value).slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const LEAVE_TYPE_MAP: Record<string, string> = {
  CASUAL: "Casual Leave",
  SICK: "Sick Leave",
  EARNED: "Earned Leave",
  UNPAID: "Unpaid Leave",
};

const LEAVE_STATUS_MAP: Record<string, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30" },
  APPROVED: { label: "Approved", className: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30" },
  REJECTED: { label: "Rejected", className: "bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30" },
  CANCELLED: { label: "Cancelled", className: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30" },
};

export default function LeavesPage() {
  const promptText = usePromptText();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [dialogOpen, setDialogOpen] = useState(false);

  // Own balance, plus whether this account may approve leave (the server's answer, so no button ends in a 403).
  const { data: balance } = useQuery<LeaveBalance>({
    queryKey: ["leave-balance", user?.id],
    enabled: !!user?.id,
    queryFn: ({ signal }) => apiJson<LeaveBalance>(`/api/leaves/balance?userId=${user?.id}`, { signal }),
  });
  const canApprove = balance?.canApprove === true;
  const refreshLeaves = () => {
    qc.invalidateQueries({ queryKey: getListLeaveRequestsQueryKey() });
    qc.invalidateQueries({ queryKey: ["leave-balance"] });
  };

  // List of current user's leave requests
  const { data: myLeaves, isLoading: myLeavesLoading, isError: myLeavesError, error: myLeavesErr, refetch: refetchMyLeaves } = useListLeaveRequests(
    { userId: user?.id },
    {
      query: {
        queryKey: getListLeaveRequestsQueryKey({ userId: user?.id }),
        enabled: !!user?.id,
      },
    }
  );

  // List of all leave requests (for approvals tab)
  const { data: pendingLeaves, isLoading: allLeavesLoading, isError: allLeavesError, error: allLeavesErr, refetch: refetchAllLeaves } = useListLeaveRequests(
    { status: "PENDING" },
    {
      query: {
        queryKey: getListLeaveRequestsQueryKey({ status: "PENDING" }),
        enabled: canApprove,
      },
    }
  );

  // Your own request is decided by someone else.
  const allLeaves = pendingLeaves?.filter((l) => l.userId !== user?.id);

  // A notification link (?id=) opens the tab holding that request, scrolls to it and highlights it.
  const linkedId = new URLSearchParams(useSearch()).get("id");
  const [tab, setTab] = useState("my-leaves");
  const isMine = !!linkedId && !!myLeaves?.some((l) => l.id === linkedId);
  const isWaiting = !!linkedId && !!allLeaves?.some((l) => l.id === linkedId);
  useEffect(() => {
    if (isMine) setTab("my-leaves");
    else if (isWaiting) setTab("approvals");
  }, [linkedId, isMine, isWaiting]);
  const showRow = useCallback((row: HTMLTableRowElement | null) => row?.scrollIntoView?.({ block: "center" }), []);
  const linkedRow = (id: string) =>
    id === linkedId ? { ref: showRow, "aria-current": true, className: "bg-primary/10 ring-2 ring-inset ring-primary" } : {};

  const createMutation = useCreateLeaveRequest({
    mutation: {
      onSuccess: () => {
        toast.success("Leave request submitted");
        refreshLeaves();
        setDialogOpen(false);
        reset();
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to submit request"));
      },
    },
  });

  const approveMutation = useApproveLeaveRequest({
    mutation: {
      onSuccess: () => {
        toast.success("Leave request approved");
        refreshLeaves();
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to approve request"));
        refreshLeaves(); // it may be decided or withdrawn already
      },
    },
  });

  const rejectMutation = useRejectLeaveRequest({
    mutation: {
      onSuccess: () => {
        toast.success("Leave request rejected");
        refreshLeaves();
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to reject request"));
        refreshLeaves();
      },
    },
  });

  const { register, handleSubmit, control, reset, getValues, formState: { errors } } = useForm<LeaveRequestInput>({
    defaultValues: { type: "CASUAL", startDate: "", endDate: "", reason: "" },
  });

  const onSubmit = (data: LeaveRequestInput) => {
    createMutation.mutate({ data });
  };

  // One review at a time per request: both buttons are disabled while either call for that row is in flight.
  const reviewingId = approveMutation.isPending
    ? approveMutation.variables?.id
    : rejectMutation.isPending
      ? rejectMutation.variables?.id
      : undefined;
  const reviewBusy = approveMutation.isPending || rejectMutation.isPending;

  const handleApprove = (id: string) => {
    if (reviewBusy) return;
    approveMutation.mutate({ id });
  };

  const handleReject = async (id: string) => {
    if (reviewBusy) return;
    const reason = await promptText({
      title: "Reject this leave request?",
      description: "The employee will be notified that the request was rejected.",
      confirmLabel: "Reject",
      inputLabel: "Reason (optional)",
      inputPlaceholder: "Shown to the employee in the notification",
    });
    if (reason === null) return;
    rejectMutation.mutate({ id, data: reason.trim() ? { reason: reason.trim() } : undefined });
  };

  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const handleWithdraw = async (id: string) => {
    if (withdrawingId) return;
    if (!(await confirm({
      title: "Withdraw this leave request?",
      description: "It has not been decided yet. Nothing is taken from your balance.",
      confirmLabel: "Withdraw",
      cancelLabel: "Keep request",
    }))) return;
    setWithdrawingId(id);
    try {
      await apiJson(`/api/leaves/${encodeURIComponent(id)}/withdraw`, { method: "POST" });
      toast.success("Leave request withdrawn");
    } catch (err) {
      toast.error(errorMessage(err, "Could not withdraw the request"));
    } finally {
      setWithdrawingId(null);
      refreshLeaves();
    }
  };

  const calculateDays = (start: string, end: string) => {
    const days = differenceInCalendarDays(parseDay(end), parseDay(start)) + 1;
    return Number.isFinite(days) && days > 0 ? days : 0;
  };

  const validateEnd = (end: string) => {
    const start = getValues("startDate");
    if (!end || !start) return true;
    if (end < start) return "End date cannot be before the start date";
    if (calculateDays(start, end) > MAX_LEAVE_RANGE_DAYS) return `A request can cover at most ${MAX_LEAVE_RANGE_DAYS} days`;
    if (start.slice(0, 4) !== end.slice(0, 4)) return "A request cannot span two calendar years; submit one per year";
    return true;
  };

  return (
    <div className="p-6 space-y-6 animated-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold font-heading">Leaves</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Submit leave requests and view approval status
          </p>
        </div>
        <Button onClick={() => setDialogOpen(true)} className="gap-2 btn-micro-anim" data-testid="request-leave-btn">
          <Plus className="h-4 w-4" /> Request Leave
        </Button>
      </div>

      {balance && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {([
            ["Casual Leave", balance.casualTotal, balance.casualUsed],
            ["Sick Leave", balance.sickTotal, balance.sickUsed],
            ["Earned Leave", balance.earnedTotal, balance.earnedUsed],
          ] as const).map(([label, total, used]) => (
            <Card key={label} className="shadow-sm border border-border">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-xl font-bold">{Math.max(0, total - used)} <span className="text-sm font-normal text-muted-foreground">of {total} days left</span></p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="my-leaves">My Requests</TabsTrigger>
          {canApprove && (
            <TabsTrigger value="approvals" data-testid="approvals-tab">
              Pending Approvals ({allLeaves?.length ?? 0})
            </TabsTrigger>
          )}
          {canApprove && <TabsTrigger value="approved">Approved Leave</TabsTrigger>}
        </TabsList>

        <TabsContent value="my-leaves">
          <Card className="shadow-sm border border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold">Leave History</CardTitle>
            </CardHeader>
            <CardContent>
              {myLeavesError && !myLeaves ? (
                <LoadErrorState title="Could not load your leave requests" error={myLeavesErr} onRetry={() => void refetchMyLeaves()} />
              ) : myLeavesLoading ? (
                <div className="space-y-2">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="h-10 w-full" />
                  ))}
                </div>
              ) : (myLeaves ?? []).length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Calendar className="h-10 w-10 mx-auto mb-2 opacity-30" />
                  <p className="font-medium">No leave requests found</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead>Duration</TableHead>
                      <TableHead>Days</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead className="text-right">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(myLeaves ?? []).map((l) => {
                      const statusInfo = LEAVE_STATUS_MAP[l.status ?? "PENDING"] ?? { label: l.status, className: "bg-slate-100 text-slate-800 dark:bg-slate-500/15 dark:text-slate-300" };
                      // Once approved, show the working days actually charged to the balance.
                      const { daysCharged, rejectReason } = l as { daysCharged?: number | null; rejectReason?: string | null };
                      const days = l.status === "APPROVED" && daysCharged != null ? daysCharged : calculateDays(l.startDate, l.endDate);
                      return (
                        <TableRow key={l.id} {...linkedRow(l.id)}>
                          <TableCell className="font-medium">
                            {LEAVE_TYPE_MAP[l.type] ?? l.type}
                          </TableCell>
                          <TableCell>
                            {format(parseDay(l.startDate), "dd MMM")} - {format(parseDay(l.endDate), "dd MMM, yyyy")}
                          </TableCell>
                          <TableCell>{days} {days === 1 ? "day" : "days"}</TableCell>
                          <TableCell className="max-w-[200px] truncate" title={l.reason || ""}>
                            {l.reason || "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <Badge variant="outline" className={statusInfo.className}>
                              {statusInfo.label}
                            </Badge>
                            {l.status === "REJECTED" && rejectReason && (
                              <p className="text-xs text-muted-foreground mt-1">{rejectReason}</p>
                            )}
                            {l.status === "PENDING" && (
                              <Button size="sm" variant="ghost" className="ml-2 h-7 text-xs" disabled={withdrawingId !== null} onClick={() => void handleWithdraw(l.id)}>
                                Withdraw
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {canApprove && (
          <TabsContent value="approved">
            <ApprovedLeaves currentUserId={user?.id} />
          </TabsContent>
        )}

        {canApprove && (
          <TabsContent value="approvals">
            <Card className="shadow-sm border border-border">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">Pending Approvals</CardTitle>
                <CardDescription>Review and action leave requests submitted by staff members</CardDescription>
              </CardHeader>
              <CardContent>
                {allLeavesError && !allLeaves ? (
                  <LoadErrorState title="Could not load pending approvals" error={allLeavesErr} onRetry={() => void refetchAllLeaves()} />
                ) : allLeavesLoading ? (
                  <div className="space-y-2">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : (allLeaves ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">No pending leave requests to review.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Employee</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Days</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(allLeaves ?? []).map((l) => {
                        const days = calculateDays(l.startDate, l.endDate);
                        return (
                          <TableRow key={l.id} {...linkedRow(l.id)}>
                            <TableCell className="font-semibold flex items-center gap-2">
                              <User className="h-4 w-4 text-muted-foreground shrink-0" />
                              <span>{l.userName ?? "Unknown"}</span>
                            </TableCell>
                            <TableCell>{LEAVE_TYPE_MAP[l.type] ?? l.type}</TableCell>
                            <TableCell>
                              {format(parseDay(l.startDate), "dd MMM")} - {format(parseDay(l.endDate), "dd MMM, yyyy")}
                            </TableCell>
                            <TableCell>{days} {days === 1 ? "day" : "days"}</TableCell>
                            <TableCell className="max-w-[200px] truncate" title={l.reason || ""}>
                              {l.reason || "—"}
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex justify-end gap-1.5">
                                <Button aria-label="Approve leave request"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleApprove(l.id)}
                                  disabled={reviewBusy}
                                  className="h-8 text-emerald-700 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-50"
                                  title={reviewingId === l.id ? "Working..." : "Approve"}
                                  data-testid={`approve-leave-${l.id}`}
                                >
                                  <Check className="h-4 w-4" />
                                </Button>
                                <Button aria-label="Reject leave request"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleReject(l.id)}
                                  disabled={reviewBusy}
                                  className="h-8 text-rose-700 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50"
                                  title={reviewingId === l.id ? "Working..." : "Reject"}
                                  data-testid={`reject-leave-${l.id}`}
                                >
                                  <X className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {/* Request Leave Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request Leave</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 mt-2">
            <div className="space-y-1.5">
              <Label>Leave Type</Label>
              <Controller
                control={control}
                name="type"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger aria-label="Leave Type" data-testid="leave-type-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CASUAL">Casual Leave</SelectItem>
                      <SelectItem value="SICK">Sick Leave</SelectItem>
                      <SelectItem value="EARNED">Earned Leave</SelectItem>
                      <SelectItem value="UNPAID">Unpaid Leave</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Start Date</Label>
                <Input aria-label="Start Date"
                  {...register("startDate", { required: "Required", deps: ["endDate"] })}
                  type="date"
                  aria-invalid={!!errors.startDate}
                  data-testid="leave-start-date"
                />
                {errors.startDate && <p className="text-xs text-destructive">{errors.startDate.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label>End Date</Label>
                <Input aria-label="End Date"
                  {...register("endDate", { required: "Required", validate: validateEnd })}
                  type="date"
                  aria-invalid={!!errors.endDate}
                  data-testid="leave-end-date"
                />
                {errors.endDate && <p className="text-xs text-destructive">{errors.endDate.message}</p>}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Textarea aria-label="Reason"
                {...register("reason")}
                placeholder="Reason for leave request..."
                rows={3}
                data-testid="leave-reason"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending} data-testid="submit-leave-btn">
                {createMutation.isPending ? "Submitting..." : "Submit Request"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
