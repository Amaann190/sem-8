import { format } from "date-fns";
import { RefreshCw } from "lucide-react";
import { useAuth } from "@/App";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { countReportsByStatus } from "@/components/reports/report-status";
import { hasModuleAccess, isManagerOrAdminRole } from "@/lib/permissions";
import { canOpenPath } from "@/lib/route-registry";
import type { EmployeeStats } from "./dashboard-types";
import { DeadlinesActivityRow } from "./employee/deadlines-activity-row";
import { computeTaskStats } from "./employee/employee-task-stats";
import { FinanceQuickAccess } from "./employee/finance-quick-access";
import { ManagerReviewQueue } from "./employee/manager-review-queue";
import { ProgressCard } from "./employee/progress-card";
import { ProjectsCard } from "./employee/projects-card";
import { AttendanceSummaryCard, LeaveSummaryCard, TasksSummaryCard, WorkReportsSummaryCard } from "./employee/summary-cards";
import { UpcomingTasksCard } from "./employee/upcoming-tasks-card";
import { useEmployeeDashboardData } from "./employee/use-employee-dashboard-data";
import { useTaskReviewActions } from "./use-task-review-actions";

type LeaveRow = { id: string; status: string; type?: string; reason?: string | null; createdAt?: string | null; reviewedAt?: string | null };

/** A worked day inside approved leave splits the request into two rows with the same submission and approval times: one request. */
const countRequests = (rows: LeaveRow[]) =>
  new Set(rows.map((l) => (l.reviewedAt ? [l.type, l.createdAt, l.reviewedAt, l.reason].join("|") : l.id))).size;

const isOpenTask = (status?: string | null) => status !== "COMPLETED" && status !== "DONE";

export function EmployeeDashboard({
  stats,
  refetchStats,
  greeting,
  todayStr,
  navigate,
}: {
  stats: EmployeeStats | null | undefined;
  refetchStats: () => void;
  greeting: string;
  todayStr: string;
  navigate: (path: string) => void;
}) {
  const { user } = useAuth();
  const { actingTaskIds, updateStatus, approveTask, requestChanges } = useTaskReviewActions(refetchStats);

  // Same rule as the sidebar and the pages themselves, so no tile leads to (or loads from) a refused page.
  const canInvoices = canOpenPath(user, "/invoices");
  const canQuotations = canOpenPath(user, "/quotations");
  const canPurchaseOrders = canOpenPath(user, "/purchase-orders");

  const { attendanceToday, myWorkReports, myLeaves, recentActivity, unreadNotifications, financeSummary, purchaseOrders, quotations } = useEmployeeDashboardData(user?.id, {
    tasks: hasModuleAccess(user, "tasks"),
    invoices: canInvoices,
    quotations: canQuotations,
    purchaseOrders: canPurchaseOrders,
  });

  const safeStats: EmployeeStats = stats || {};
  const myTasks = safeStats.myTasks || [];
  const myProjects = safeStats.myProjects || safeStats.assignedProjects || [];
  const summary = safeStats.myWorkSummary || safeStats.employeeSummary || {};
  const taskStats = computeTaskStats(myTasks, summary);

  const attendance = attendanceToday.data;
  const isCheckedIn = Boolean(attendance?.checkedIn);
  const checkInFmt = attendance?.checkInAt ? format(new Date(attendance.checkInAt), "hh:mm a") : "—";
  const checkOutFmt = attendance?.checkOutAt ? format(new Date(attendance.checkOutAt), "hh:mm a") : isCheckedIn ? "Active" : "—";

  // Counts are for this user's own reports and leaves only (see useEmployeeDashboardData).
  const reportCounts = countReportsByStatus(myWorkReports.data ?? []);
  const leaves: LeaveRow[] = myLeaves.data ?? [];
  const pendingLeaves = countRequests(leaves.filter((l) => l.status === "PENDING"));
  const approvedLeaves = countRequests(leaves.filter((l) => l.status === "APPROVED"));

  const unreadCount = unreadNotifications.data?.unreadCount ?? 0;
  const isManager = isManagerOrAdminRole(user) || Boolean(safeStats.isManager);

  const upcomingTasks = myTasks
    .filter((t) => isOpenTask(t.status))
    .sort((a, b) => {
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
    })
    .slice(0, 8);

  return (
    <div className="p-6 space-y-6 animated-fade-in text-foreground max-w-screen-xl mx-auto">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold font-heading">
            {greeting}, {safeStats.employeeName?.split(" ")[0] || user?.name?.split(" ")[0] || "there"} 👋
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">{todayStr}</p>
        </div>
        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <Badge variant="outline" className="text-xs gap-1.5 px-2.5 py-1 bg-primary/5 text-primary">
              🔔 {unreadCount} new notification{unreadCount !== 1 ? "s" : ""}
            </Badge>
          )}
          <Button variant="outline" size="sm" onClick={() => refetchStats()} className="h-8 gap-1.5 text-xs">
            <RefreshCw className="h-3 w-3" /> Refresh
          </Button>
        </div>
      </div>

      <FinanceQuickAccess
        navigate={navigate}
        canInvoices={canInvoices}
        canQuotations={canQuotations}
        canPurchaseOrders={canPurchaseOrders}
        invoiceCount={financeSummary.data?.totalInvoices}
        quotationCount={quotations.data?.length}
        purchaseOrderCount={purchaseOrders.data?.length}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <AttendanceSummaryCard
          status={attendance?.status ?? null}
          isCheckedIn={isCheckedIn}
          checkIn={checkInFmt}
          checkOut={checkOutFmt}
          onClick={() => navigate("/employee/attendance")}
        />
        <TasksSummaryCard stats={taskStats} onClick={() => navigate("/employee/tasks")} />
        <WorkReportsSummaryCard
          pending={reportCounts.pendingReview}
          approved={reportCounts.approved}
          needsChanges={reportCounts.needsChanges}
          onClick={() => navigate("/employee/work-reports")}
        />
        <LeaveSummaryCard pending={pendingLeaves} approved={approvedLeaves} onClick={() => navigate("/employee/leave")} />
      </div>

      {isManager && (
        <ManagerReviewQueue
          tasks={safeStats.tasksInReview || []}
          actingTaskIds={actingTaskIds}
          navigate={navigate}
          onApprove={approveTask}
          onRequestChanges={requestChanges}
        />
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <UpcomingTasksCard tasks={upcomingTasks} actingTaskIds={actingTaskIds} navigate={navigate} onUpdateStatus={updateStatus} />
        <ProgressCard stats={taskStats} inProgressCount={myTasks.filter((t) => t.status === "IN_PROGRESS").length} />
      </div>

      {canOpenPath(user, "/employee/projects") && <ProjectsCard projects={myProjects} navigate={navigate} />}

      <DeadlinesActivityRow deadlines={safeStats.upcomingDeadlines || []} activity={recentActivity.data ?? []} />
    </div>
  );
}
