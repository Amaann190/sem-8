import { downloadBlob } from "@/lib/download";
import { useEffect, useState } from "react";
import { useSearch } from "wouter";
import { useListAssignableUsers, useListAttendance, useListUsers, useGetTodayAttendance, getListAttendanceQueryKey } from "@workspace/api-client-react";
import type { Attendance, ListAttendanceParams } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/App";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertTriangle, ClipboardPen, Download } from "lucide-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { OvertimePanel } from "@/components/attendance/overtime-panel";
import { CorrectionDialog, type CorrectionTarget } from "@/components/attendance/correction-dialog";
import { CorrectionsPanel } from "@/components/attendance/corrections-panel";
import { ShiftCard } from "@/components/attendance/shift-card";
import { LiveBoard } from "@/components/attendance/live-board";
import { MonthlySummary } from "@/components/attendance/monthly-summary";
import { AttendanceHistoryTable } from "@/components/attendance/history-table";
import { buildAttendanceCsv } from "@/lib/attendance-utils";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST, todayIST } from "@/lib/ist";
import { usePageState } from "@/hooks/use-paged-list";
import { Pagination } from "@/components/common/pagination";
import { paginate } from "@/lib/paging";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

interface ProcessAbsentResult {
  skipped?: boolean;
  reason?: string;
  markedAbsentCount?: number;
  markedLeaveCount?: number;
}

function downloadCsv(csv: string, month: string) {
  const blob = new Blob([csv], { type: "text/csv" });
  downloadBlob(blob, `attendance-${month}.csv`);
}

export default function AttendancePage() {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const { user } = useAuth();
  // Asked of the server, so the page offers exactly what the list and "mark absent" routes will accept.
  const { data: todayStatus } = useGetTodayAttendance();
  const access = todayStatus as { canViewAll?: boolean; canMarkAbsent?: boolean; canCorrect?: boolean } | undefined;
  const isUserAdminOrManager = access?.canViewAll === true;
  const canCorrect = access?.canCorrect === true;
  const [correcting, setCorrecting] = useState<CorrectionTarget | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string>("ALL");
  const [month, setMonth] = useState(currentMonthIST);
  const [markingAbsent, setMarkingAbsent] = useState(false);
  const { data: usersList, isError: usersFailed } = useListUsers({ query: { enabled: isUserAdminOrManager } as never });
  // The team list needs more rights than correcting a day does; without them the names-only list fills the picker.
  const namesOnly = canCorrect && (!isUserAdminOrManager || usersFailed);
  const { data: names, isError: namesFailed } = useListAssignableUsers({ query: { enabled: namesOnly } as never });
  const people: Array<{ id: string; name: string }> = (namesOnly ? names : usersList) ?? [];

  // A notification link (?correction=) opens the Corrections tab, which highlights that request.
  const linkedCorrection = new URLSearchParams(useSearch()).get("correction");
  const [tab, setTab] = useState(linkedCorrection ? "corrections" : "overtime");
  useEffect(() => {
    if (linkedCorrection) setTab("corrections");
  }, [linkedCorrection]);

  const monthValid = MONTH_RE.test(month);
  const thisMonth = currentMonthIST();

  // The server accepts ?month=YYYY-MM, so only the visible month is fetched (not the whole history).
  const historyParams: ListAttendanceParams = {
    month: monthValid ? month : thisMonth,
    ...(!isUserAdminOrManager && user?.id ? { userId: user.id } : selectedUserId !== "ALL" ? { userId: selectedUserId } : {}),
  };
  const { data: attendanceHistory, isLoading: historyLoading, isError: historyError } = useListAttendance(historyParams);

  // The live board only needs today's rows, so it asks for just that day (`from`/`to`, not in the generated hooks)
  // instead of downloading the whole month for everyone.
  const today = todayIST();
  const { data: liveMonth, isLoading: liveLoading } = useQuery<Attendance[]>({
    queryKey: [...getListAttendanceQueryKey(), { from: today, to: today }],
    queryFn: () => apiJson<Attendance[]>(`/api/attendance?from=${today}&to=${today}`),
    enabled: isUserAdminOrManager,
  });

  const history = (attendanceHistory ?? []) as (Attendance & { id: string })[];
  // The table shows 50 rows a page; the CSV export and the monthly summary still use the whole month.
  const [historyPage, setHistoryPage] = usePageState(`${month}|${selectedUserId}`);
  const liveBoardUsers = isUserAdminOrManager
    ? ((liveMonth ?? []) as (Attendance & { id: string })[]).filter((r) => {
        const activeRegular = !!r.checkInAt && !r.checkOutAt;
        const activeOvertime = !!r.overtimeCheckInAt && !r.overtimeCheckOutAt;
        return r.date === today && (activeRegular || activeOvertime);
      })
    : [];

  const handleMarkAbsent = async () => {
    if (markingAbsent) return;
    if (!(await confirmAction({
      title: "Mark absent for today?",
      description: "Everyone without a check-in today will be marked absent (or on leave where a leave is approved). This affects attendance and payroll records.",
      confirmLabel: "Mark Absent",
    }))) return;
    setMarkingAbsent(true);
    try {
      const data = await apiJson<ProcessAbsentResult>("/api/attendance/process-absent", {
        method: "POST",
        body: { date: todayIST() },
      });
      if (data?.skipped) {
        toast.info(data.reason || "Processing skipped");
      } else {
        const absent = data?.markedAbsentCount ?? 0;
        const onLeave = data?.markedLeaveCount ?? 0;
        toast.success(`Done: ${absent} absent, ${onLeave} on leave marked (${absent + onLeave} total)`);
      }
      qc.invalidateQueries({ queryKey: getListAttendanceQueryKey() });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to process absent records"));
    } finally {
      setMarkingAbsent(false);
    }
  };

  return (
    <div className="p-6 space-y-6 animated-fade-in">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold font-heading">Attendance</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {isUserAdminOrManager
              ? "Daily check-in, break tracking, live board & history logs"
              : "Track your daily check-in, breaks & attendance history"}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {access?.canMarkAbsent && (
            <Button
              variant="outline"
              size="sm"
              disabled={markingAbsent}
              className="gap-2 border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-950/20"
              onClick={handleMarkAbsent}
            >
              <AlertTriangle className="h-4 w-4" /> {markingAbsent ? "Marking..." : "Mark Absent (Today)"}
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-2" onClick={() => setCorrecting({ mode: "request" })}>
            <ClipboardPen className="h-4 w-4" /> Ask for a Correction
          </Button>
          {canCorrect && (
            <Button variant="outline" size="sm" className="gap-2" onClick={() => setCorrecting({ mode: "direct" })}>
              <ClipboardPen className="h-4 w-4" /> Correct a Day
            </Button>
          )}
          {history.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => downloadCsv(buildAttendanceCsv(history), historyParams.month ?? thisMonth)}
            >
              <Download className="h-4 w-4" /> Export CSV
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <ShiftCard userName={user?.name} systemRole={user?.systemRole} />
        {isUserAdminOrManager ? (
          <LiveBoard rows={liveBoardUsers} loading={liveLoading} />
        ) : (
          <MonthlySummary records={history} month={historyParams.month ?? thisMonth} loading={historyLoading} />
        )}
      </div>

      <Card className="shadow-sm border border-border">
        <CardHeader className="pb-3 flex flex-row items-center justify-between flex-wrap gap-2">
          <div>
            <CardTitle className="text-base font-semibold">Attendance Logs & History</CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              {isUserAdminOrManager ? "Company-wide employee attendance & shift records" : "Your personal attendance & shift logs"}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Input
              type="month"
              value={month}
              max={thisMonth}
              onChange={(e) => setMonth(e.target.value)}
              aria-label="Month"
              aria-invalid={!monthValid}
              className="h-8 text-xs w-40 bg-background"
            />
            {isUserAdminOrManager && (
              <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                <SelectTrigger aria-label="All Team Members" className="h-8 text-xs w-52 bg-background">
                  <SelectValue placeholder="All Team Members" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">👥 All Team Members</SelectItem>
                  {(usersList ?? []).map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name} ({u.systemRole || u.role || "Employee"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <AttendanceHistoryTable rows={paginate(history, historyPage)} loading={historyLoading} isError={historyError} showEmployee={isUserAdminOrManager}
            canCorrect={(r) => r.userId === user?.id || canCorrect}
            onCorrect={(r) => setCorrecting(r.userId === user?.id
              ? { mode: "request", date: r.date ?? undefined }
              : { mode: "direct", date: r.date ?? undefined, userId: r.userId, userName: r.userName })}
          />
          <Pagination page={historyPage} total={history.length} onPageChange={setHistoryPage} noun="records" />
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overtime">Overtime</TabsTrigger>
          <TabsTrigger value="corrections">Corrections</TabsTrigger>
        </TabsList>
        <TabsContent value="overtime">
          <OvertimePanel currentUserId={user?.id} title={isUserAdminOrManager ? "Overtime Approvals" : "My Overtime"} />
        </TabsContent>
        <TabsContent value="corrections">
          <CorrectionsPanel currentUserId={user?.id} canDecide={canCorrect} linkedId={linkedCorrection} />
        </TabsContent>
      </Tabs>

      <CorrectionDialog
        target={correcting}
        employees={people.filter((u) => u.id !== user?.id).map((u) => ({ id: u.id, name: u.name }))}
        employeesFailed={namesOnly && namesFailed && !names}
        onClose={() => setCorrecting(null)}
      />
    </div>
  );
}
