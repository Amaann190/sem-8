import { openAuthenticatedHtml } from "@/lib/secure-open";
import { formatINR } from "@/lib/money";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";
import { payrollNotes } from "@/lib/payroll-notes";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { firstDayOfNextMonthLabel, monthLabel } from "@/lib/month-labels";
import { useAuth } from "@/App";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useListUsers } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm, usePromptText } from "@/components/common/confirm-dialog";
import { OvertimePanel } from "@/components/attendance/overtime-panel";
import { PayDetailsDialog } from "@/components/payroll/pay-details-dialog";
import { HolidaysCard } from "@/components/settings/holidays-card";
import { zeroSalaryNames } from "@/components/payroll/pay-details-logic";
import {
  Wallet, Calendar, UserCheck, AlertCircle, Printer, Lock, LockOpen, Pencil, ShieldCheck,
} from "lucide-react";
import { format } from "date-fns";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

interface RunInfo {
  month: string;
  status: "NONE" | "DRAFT" | "FINALIZED";
  finalized: boolean;
  finalizedBy?: string | null;
  finalizedAt?: string | null;
  reopenedBy?: string | null;
  reopenedAt?: string | null;
  reopenReason?: string | null;
}

/** One row of GET /api/payroll/summary (live) or the saved snapshot (finalized). */
interface PayrollEmployee {
  userId: string;
  name?: string | null;
  userName?: string | null;
  email?: string | null;
  designation?: string | null;
  role?: string | null;
  monthlySalary?: number | null;
  baseSalary?: number | null;
  workingDays?: number | null;
  absentDays?: number | null;
  halfDays?: number | null;
  paidLeaveDays?: number | null;
  unpaidLeaveDays?: number | null;
  lopDays?: number | null;
  lopAmount?: number | null;
  overtimeHours?: number | null;
  pendingOvertimeHours?: number | null;
  overtimePay?: number | null;
  gross?: number | null;
  net?: number | null;
  netSalary?: number | null;
  bankAccountNo?: string | null;
  bankIfsc?: string | null;
}

interface PayrollSummary {
  employees?: PayrollEmployee[];
  totalOutflow?: number;
  totalGrossPayout?: number;
  totalDaysInMonth?: number;
  workingDaysInMonth?: number;
  finalized?: boolean;
  finalizedAt?: string | null;
  /** Undecided attendance corrections of the month; only sent to payroll managers. */
  pendingCorrections?: number;
  /** Notes to print with the figures (for example that statutory deductions are not calculated). */
  notes?: string[];
}

const num = (v: unknown) => Number(v) || 0;
const days = (v: unknown) => {
  const n = num(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
};
const hrs = (v: unknown) => num(v).toFixed(2);

export default function PayrollPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const confirmAction = useConfirm();
  const promptText = usePromptText();
  const [selectedMonth, setSelectedMonth] = useState(currentMonthIST);
  const [payEmployee, setPayEmployee] = useState<{ userId: string; name: string } | null>(null);
  // The month input can be cleared (empty string); only a real YYYY-MM is sent to the server.
  const monthIsValid = MONTH_RE.test(selectedMonth);
  const isRoot = String(user?.systemRole ?? user?.role ?? "").toUpperCase() === "SUPER_ADMIN";

  const { data: summary, isLoading, error, refetch: refetchSummary } = useQuery({
    queryKey: ["payroll-summary", selectedMonth],
    enabled: monthIsValid,
    queryFn: ({ signal }) => apiJson<PayrollSummary>(`/api/payroll/summary?month=${encodeURIComponent(selectedMonth)}`, { signal }),
  });

  // Run status is payroll-manager only, so it is requested only when the summary says the viewer is one.
  const isPayrollManager = Boolean((summary as { canManage?: boolean } | undefined)?.canManage);
  const { data: run } = useQuery<RunInfo>({
    queryKey: ["payroll-run", selectedMonth],
    enabled: monthIsValid && isPayrollManager,
    retry: false,
    queryFn: ({ signal }) => apiJson<RunInfo>(`/api/payroll/runs?month=${encodeURIComponent(selectedMonth)}`, { signal }),
  });
  const { data: usersList } = useListUsers({ query: { enabled: isPayrollManager } as never });
  const nameOf = (id?: string | null) => {
    if (!id) return "a payroll manager";
    return (usersList ?? []).find((x) => x.id === id)?.name ?? "a payroll manager";
  };

  const finalized = Boolean(summary?.finalized ?? run?.finalized);
  // Pending leave counts as absence until approved, and cannot be approved once the month is finalized.
  const { data: pendingLeaves } = useQuery<{ startDate: string; endDate: string }[]>({
    queryKey: ["/api/leaves", { status: "PENDING" }],
    enabled: isPayrollManager,
    queryFn: ({ signal }) => apiJson<{ startDate: string; endDate: string }[]>("/api/leaves?status=PENDING", { signal }),
  });
  const pendingLeaveCount = (pendingLeaves ?? []).filter(
    (l) => l.startDate.slice(0, 7) <= selectedMonth && l.endDate.slice(0, 7) >= selectedMonth,
  ).length;
  const notes = payrollNotes(summary?.notes);

  const employees: PayrollEmployee[] = summary?.employees || [];
  const totalOutflow = summary?.totalOutflow ?? summary?.totalGrossPayout ?? 0;
  const totalDaysInMonth = summary?.totalDaysInMonth ?? 30;

  // A month can be finalized once it has ended (the server enforces the same rule).
  const monthEnded = monthIsValid && selectedMonth < currentMonthIST();
  const availableFrom = monthIsValid ? firstDayOfNextMonthLabel(selectedMonth) : "";
  const finalizeBlockedReason = monthEnded ? null : `This month has not ended yet. It can be finalized from ${availableFrom}.`;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["payroll-summary"] });
    qc.invalidateQueries({ queryKey: ["payroll-run"] });
  };

  const finalizeMutation = useMutation({
    mutationFn: () => apiJson(`/api/payroll/runs/${selectedMonth}/finalize`, { method: "POST", body: {} }),
    onSuccess: () => { toast.success(`Payroll for ${selectedMonth} finalized`); refresh(); },
    onError: (err: unknown) => toast.error(errorMessage(err, "Could not finalize payroll")),
  });
  const reopenMutation = useMutation({
    mutationFn: (reason: string) => apiJson(`/api/payroll/runs/${selectedMonth}/reopen`, { method: "POST", body: { reason } }),
    onSuccess: () => { toast.success(`Payroll for ${selectedMonth} reopened`); refresh(); },
    onError: (err: unknown) => toast.error(errorMessage(err, "Could not reopen payroll")),
  });

  const handleFinalize = async () => {
    const pending = employees.reduce((a, e) => a + num(e.pendingOvertimeHours), 0);
    const noSalary = zeroSalaryNames(employees);
    const corrections = num(summary?.pendingCorrections);
    const ok = await confirmAction({
      title: `Finalize payroll for ${monthLabel(selectedMonth)}?`,
      description: (
        <>
          This saves every payslip for the month as it is today and locks it. Later changes to salaries, holidays,
          leaves or attendance will not change these payslips, and overtime for the month can no longer be approved.
          Only a Super Admin can reopen a finalized month.
          {noSalary.length > 0 && (
            <span className="block mt-2 font-semibold text-amber-700 dark:text-amber-400">
              {noSalary.length === 1 ? "1 employee has" : `${noSalary.length} employees have`} a salary of 0, so their payslip pays nothing: {noSalary.join(", ")}.
              If that is wrong, a Super Admin can set it under Pay details first.
            </span>
          )}
          {pendingLeaveCount > 0 && (
            <span className="block mt-2 font-semibold text-amber-700 dark:text-amber-400">
              {pendingLeaveCount} leave request(s) for this month are still pending. Decide them first: unapproved days are deducted.
            </span>
          )}
          {corrections > 0 && (
            <span className="block mt-2 font-semibold text-amber-700 dark:text-amber-400">
              {corrections === 1 ? "1 attendance correction for this month is" : `${corrections} attendance corrections for this month are`} still pending.
              Decide {corrections === 1 ? "it" : "them"} first: a correction cannot be approved once the month is finalized.
            </span>
          )}
          {pending > 0 && (
            <span className="block mt-2 font-semibold text-amber-700 dark:text-amber-400">
              {hrs(pending)} h of overtime is still pending approval and will not be paid.
            </span>
          )}
        </>
      ),
      confirmLabel: noSalary.length > 0 ? "Finalize with salary 0" : "Finalize month",
      destructive: noSalary.length > 0,
    });
    if (ok) finalizeMutation.mutate();
  };

  const handleReopen = async () => {
    const reason = await promptText({
      title: `Reopen payroll for ${selectedMonth}?`,
      description: "Payslips go back to live figures and can change until the month is finalized again. This is recorded in the audit log.",
      inputLabel: "Reason for reopening",
      inputPlaceholder: "For example: salary correction for one employee",
      required: true,
      confirmLabel: "Reopen",
    });
    if (reason !== null) reopenMutation.mutate(reason);
  };

  const sum = (pick: (e: PayrollEmployee) => number) => employees.reduce((a, e) => a + pick(e), 0);

  const register = (
    <div className="bg-card border border-border rounded-xl overflow-hidden shadow-xs">
      <div className="p-4 border-b border-border bg-muted/30 flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="font-bold text-sm">{isPayrollManager ? "Monthly Salary Register" : "My Salary"}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Net pay = Base salary + Overtime pay - Loss of pay. Payroll divides monthly salary by the working days in the
            month (Mon-Fri by default).
          </p>
        </div>
        {finalized && <span className="text-xs text-muted-foreground">Showing the saved (finalized) payslips</span>}
      </div>

      {isLoading ? (
        <div className="p-8 text-center text-muted-foreground text-sm">Loading payroll summary...</div>
      ) : error ? (
        <LoadErrorState title="Could not load the payroll summary" error={error} onRetry={() => void refetchSummary()} className="m-4 py-10" />
      ) : employees.length === 0 ? (
        <div className="p-12 text-center text-muted-foreground text-sm">
          No active employees found for this pay cycle.
        </div>
      ) : (
        <Table className="text-xs">
          <TableHeader className="bg-muted/50">
            <TableRow>
              <TableHead className="min-w-44">Employee</TableHead>
              <TableHead className="text-right">Base salary</TableHead>
              <TableHead className="text-center">Working days</TableHead>
              <TableHead className="text-center">Absent</TableHead>
              <TableHead className="text-center">Half days</TableHead>
              <TableHead className="text-center">Paid leave</TableHead>
              <TableHead className="text-center">Unpaid leave</TableHead>
              <TableHead className="text-center">LOP days</TableHead>
              <TableHead className="text-right">LOP amount (-)</TableHead>
              <TableHead className="text-right">OT hours</TableHead>
              <TableHead className="text-right">OT pay (+)</TableHead>
              <TableHead className="text-right">Gross</TableHead>
              <TableHead className="text-right">Net payable</TableHead>
              <TableHead>Bank</TableHead>
              <TableHead className="text-center">{isPayrollManager ? "Actions" : "Payslip"}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {employees.map((emp) => {
              const empName = emp.name || emp.userName || emp.email || "Employee";
              const initials = empName.split(" ").map((n) => n[0]).slice(0, 2).join("").toUpperCase() || "EM";
              const pendingOt = num(emp.pendingOvertimeHours);
              return (
                <TableRow key={emp.userId}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <div className="h-7 w-7 rounded-full bg-primary/10 text-primary font-bold text-xs flex items-center justify-center shrink-0">
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-foreground truncate">{empName}</div>
                        <div className="text-xs text-muted-foreground truncate">{emp.designation || emp.role || "Team Member"}</div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-medium">{formatINR(num(emp.monthlySalary ?? emp.baseSalary))}</TableCell>
                  <TableCell className="text-center">{days(emp.workingDays)}</TableCell>
                  <TableCell className="text-center">{days(emp.absentDays)}</TableCell>
                  <TableCell className="text-center">{days(emp.halfDays)}</TableCell>
                  <TableCell className="text-center">{days(emp.paidLeaveDays)}</TableCell>
                  <TableCell className="text-center">{days(emp.unpaidLeaveDays)}</TableCell>
                  <TableCell className="text-center font-semibold text-destructive">{days(emp.lopDays)}</TableCell>
                  <TableCell className="text-right text-destructive font-medium">
                    {num(emp.lopAmount) > 0 ? `-${formatINR(num(emp.lopAmount))}` : formatINR(0)}
                  </TableCell>
                  <TableCell className="text-right">
                    {hrs(emp.overtimeHours)}
                    {pendingOt > 0 && !finalized && (
                      <span className="block text-xs text-amber-700 dark:text-amber-400" title="Overtime waiting for manager approval; not paid yet">
                        +{hrs(pendingOt)} pending
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right text-emerald-700 dark:text-emerald-400 font-medium">
                    {num(emp.overtimePay) > 0 ? `+${formatINR(num(emp.overtimePay))}` : formatINR(0)}
                  </TableCell>
                  <TableCell className="text-right">{formatINR(num(emp.gross))}</TableCell>
                  <TableCell className="text-right font-bold text-primary">{formatINR(num(emp.net ?? emp.netSalary))}</TableCell>
                  <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                    {emp.bankAccountNo && emp.bankAccountNo !== "Not provided" ? (
                      <div>
                        <span>A/C: {emp.bankAccountNo}</span>
                        <span className="block text-xs">IFSC: {emp.bankIfsc || "-"}</span>
                      </div>
                    ) : (
                      <span className="italic opacity-60">Not configured</span>
                    )}
                  </TableCell>
                  <TableCell className="text-center whitespace-nowrap">
                    {isPayrollManager && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1 mr-1.5"
                        aria-label={`Pay details of ${empName}`}
                        onClick={() => setPayEmployee({ userId: emp.userId, name: empName })}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Pay details
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1 border-primary/30 text-primary hover:bg-primary/10"
                      title={finalized ? "Opens the saved payslip" : "Opens a live payslip (draft until the month is finalized)"}
                      onClick={() => {
                        openAuthenticatedHtml(`/api/payroll/${encodeURIComponent(emp.userId)}/payslip-pdf?month=${encodeURIComponent(selectedMonth)}`, "Payslip");
                      }}
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Payslip
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          {employees.length > 1 && (
            <TableFooter>
              <TableRow className="font-semibold">
                <TableCell>Total</TableCell>
                <TableCell className="text-right">{formatINR(sum((e) => num(e.monthlySalary ?? e.baseSalary)))}</TableCell>
                <TableCell colSpan={6} />
                <TableCell className="text-right text-destructive">-{formatINR(sum((e) => num(e.lopAmount)))}</TableCell>
                <TableCell className="text-right">{hrs(sum((e) => num(e.overtimeHours)))}</TableCell>
                <TableCell className="text-right text-emerald-700 dark:text-emerald-400">+{formatINR(sum((e) => num(e.overtimePay)))}</TableCell>
                <TableCell className="text-right">{formatINR(sum((e) => num(e.gross)))}</TableCell>
                <TableCell className="text-right text-primary">{formatINR(sum((e) => num(e.net ?? e.netSalary)))}</TableCell>
                <TableCell colSpan={2} />
              </TableRow>
            </TableFooter>
          )}
        </Table>
      )}
      <div className="px-4 py-3 border-t border-border bg-muted/20 text-xs text-muted-foreground space-y-0.5" data-testid="payroll-notes">
        {notes.map((n) => (
          <p key={n} className="flex items-start gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 mt-px shrink-0" aria-hidden="true" /> <span>Note: {n}</span>
          </p>
        ))}
      </div>
    </div>
  );

  return (
    <div className="p-6 animated-fade-in space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
            <Wallet className="h-6 w-6 text-primary" />
            {summary && !isPayrollManager ? "My Payslips" : "Payroll, Salaries & Compensation"}
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Attendance-based loss-of-pay deductions, approved overtime and printable salary slips.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 bg-muted/60 px-3 py-1.5 rounded-lg border border-border">
            <Calendar className="h-4 w-4 text-muted-foreground" />
            <input
              type="month"
              aria-label="Payroll month"
              value={selectedMonth}
              onChange={(e) => {
                // Ignore a cleared field: keep the last valid month instead of querying with "".
                if (MONTH_RE.test(e.target.value)) setSelectedMonth(e.target.value);
              }}
              className="bg-transparent text-sm font-semibold focus:outline-none"
            />
          </div>

          {finalized && (
            <Badge className="gap-1 bg-emerald-700 border-emerald-600 text-white">
              <Lock className="h-3 w-3" /> Finalized
            </Badge>
          )}

          {isPayrollManager && !finalized && (
            <span title={finalizeBlockedReason ?? "Saves and locks this month's payslips"} className="inline-flex">
              <Button
                size="sm"
                className="gap-1.5"
                disabled={!monthEnded || !monthIsValid || finalizeMutation.isPending}
                onClick={handleFinalize}
              >
                <ShieldCheck className="h-4 w-4" /> Finalize month
              </Button>
            </span>
          )}
          {isRoot && finalized && (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={reopenMutation.isPending} onClick={handleReopen}>
              <LockOpen className="h-4 w-4" /> Reopen
            </Button>
          )}
        </div>
      </div>

      {/* Finalized / reopened / not-yet-ended notices */}
      {finalized && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <Lock className="h-4 w-4 shrink-0" />
          <span>
            Finalized
            {run?.finalizedBy && <> by <b>{nameOf(run.finalizedBy)}</b></>}
            {(run?.finalizedAt ?? summary?.finalizedAt) && <> on {format(new Date((run?.finalizedAt ?? summary?.finalizedAt) as string), "d MMM yyyy, h:mm a")}</>}
            . Payslips are saved and will not change when salaries or holidays change later.
          </span>
        </div>
      )}
      {!finalized && run?.status === "DRAFT" && run.reopenedAt && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          Reopened by <b>{nameOf(run.reopenedBy)}</b> on {format(new Date(run.reopenedAt), "d MMM yyyy, h:mm a")}
          {run.reopenReason && <> (reason: {run.reopenReason})</>}. Figures are live until the month is finalized again.
        </div>
      )}
      {isPayrollManager && !finalized && !monthEnded && monthIsValid && (
        <div className="text-xs text-muted-foreground">{finalizeBlockedReason}</div>
      )}

      {/* Summary Scorecard */}
      <div className={`grid grid-cols-1 gap-4 ${isPayrollManager ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <Card className="bg-primary/[0.04] border-primary/20">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase">{isPayrollManager ? "Total Salary Outflow" : "My Pay This Month"}</p>
              <p className="text-2xl font-bold font-heading mt-1 flex items-center gap-1 text-primary">
                {formatINR(num(totalOutflow))}
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
              <Wallet className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        {isPayrollManager && (
          <Card className="bg-emerald-500/[0.04] border-emerald-500/20">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase">Team On Payroll</p>
                <p className="text-2xl font-bold font-heading mt-1 text-emerald-700 dark:text-emerald-400">
                  {employees.length} Members
                </p>
              </div>
              <div className="h-10 w-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
                <UserCheck className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        )}

        <Card className="bg-blue-500/[0.04] border-blue-500/20">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase">Pay Period</p>
              <p className="text-lg font-bold font-heading mt-1 text-blue-600 dark:text-blue-400">
                {monthIsValid ? monthLabel(selectedMonth) : "-"} ({summary?.workingDaysInMonth ?? "-"} working of {totalDaysInMonth} days)
              </p>
            </div>
            <div className="h-10 w-10 rounded-xl bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Calendar className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {isPayrollManager ? (
        <Tabs defaultValue="register">
          <TabsList>
            <TabsTrigger value="register">Salary register</TabsTrigger>
            <TabsTrigger value="overtime">
              Overtime approvals{!finalized && sum((e) => num(e.pendingOvertimeHours)) > 0 ? ` (${hrs(sum((e) => num(e.pendingOvertimeHours)))} h pending)` : ""}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="register">{register}</TabsContent>
          <TabsContent value="overtime">
            <OvertimePanel currentUserId={user?.id} title="Overtime Approvals" month={selectedMonth} onMonthChange={setSelectedMonth} />
          </TabsContent>
        </Tabs>
      ) : (
        register
      )}
      <HolidaysCard explainNoAccess={isPayrollManager} />
      {isPayrollManager && <PayDetailsDialog employee={payEmployee} onClose={() => setPayEmployee(null)} />}
    </div>
  );
}
