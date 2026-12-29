import { useMemo, useState } from "react";
import { getGetDashboardStatsQueryKey, getListContentPostsQueryKey, useGetDashboardStats, useListContentPosts } from "@workspace/api-client-react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/App";
import { useLocation } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IndianRupee, Landmark, FileCheck, ShoppingBag, RefreshCw } from "lucide-react";

import { StatCard } from "@/components/dashboard/dashboard-components";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { EmployeeDashboard } from "@/components/dashboard/employee-dashboard";
import { SetupChecklist } from "@/components/dashboard/admin/setup-checklist";
import type { AdminStats, EmployeeStats, RevenuePoint } from "@/components/dashboard/dashboard-types";
import { currentWeekIST, greetingIST, todayLabelIST } from "@/components/dashboard/dashboard-time";
import { useTaskReviewActions } from "@/components/dashboard/use-task-review-actions";
import {
  DashboardSkeleton,
  BusinessSummaryCards,
  TasksInReviewAdminSection,
  RevenueAndOperationsSection,
  PipelineAndHealthSection,
  MonthOverviewAndInsightsSection,
  DeadlinesAndContentSection,
} from "@/components/dashboard/dashboard-admin-sections";

import { getPostDateKey } from "@/components/content/content-constants";
import { canManageModule, isSuperAdminRole } from "@/lib/permissions";
import { apiJson } from "@/lib/api-fetch";
import { formatINR } from "@/lib/money";

interface ContentPostLite {
  scheduledAt?: string | null;
  platform?: string | null;
}

export default function DashboardPage() {
  const { user, token } = useAuth();
  const [, navigate] = useLocation();
  const [chartRange, setChartRange] = useState<string>("6m");

  const { data: statsData, isLoading: statsLoading, isError: statsError, error: statsErr, refetch: refetchStats } = useGetDashboardStats({
    query: {
      queryKey: getGetDashboardStatsQueryKey(),
      staleTime: 60_000,
      refetchInterval: 120_000,
      refetchOnWindowFocus: false,
    },
  });
  const stats = statsData as (AdminStats & EmployeeStats) | undefined;
  const { actingTaskIds, approveTask, requestChanges } = useTaskReviewActions(() => {
    refetchStats();
  });

  // Only the root account can see cross-section company-wide metrics.
  const isEmployee = !isSuperAdminRole(user?.systemRole);
  const showEmployeeView = isEmployee || Boolean(stats?.isEmployee);

  const { data: revenueChart, isLoading: chartLoading } = useQuery<RevenuePoint[]>({
    queryKey: ["revenue-chart", chartRange],
    queryFn: () => apiJson<RevenuePoint[]>(`/api/dashboard/revenue-chart?range=${encodeURIComponent(chartRange)}`),
    enabled: !!token && !isEmployee,
  });

  // This week's content (Monday..Sunday, IST). The week can straddle two months, so both are fetched.
  const week = useMemo(() => currentWeekIST(), []);
  const canViewContent = canManageModule(user, "content") && !showEmployeeView;
  // The keys must name the fields too: under `{ month }` alone the content calendar would open on these trimmed rows.
  const startMonthParams = { month: week.startMonth, fields: "scheduledAt,platform" };
  const endMonthParams = { month: week.endMonth, fields: "scheduledAt,platform" };
  const { data: startMonthPosts } = useListContentPosts(
    startMonthParams,
    { query: { queryKey: getListContentPostsQueryKey(startMonthParams), enabled: canViewContent } },
  );
  const { data: endMonthPosts } = useListContentPosts(
    endMonthParams,
    { query: { queryKey: getListContentPostsQueryKey(endMonthParams), enabled: canViewContent && week.endMonth !== week.startMonth } },
  );

  const { allWeekPosts, postsByDay } = useMemo(() => {
    const monthPosts = [
      ...((startMonthPosts ?? []) as ContentPostLite[]),
      ...(week.endMonth !== week.startMonth ? ((endMonthPosts ?? []) as ContentPostLite[]) : []),
    ];
    const byDay: Record<string, { platform: string }[]> = {};
    const inWeek: ContentPostLite[] = [];
    for (const p of monthPosts) {
      if (!p.scheduledAt) continue;
      const dayKey = getPostDateKey(p.scheduledAt);
      if (!dayKey || !week.days.includes(dayKey)) continue;
      inWeek.push(p);
      (byDay[dayKey] ??= []).push({ platform: p.platform ?? "INSTAGRAM" });
    }
    return { allWeekPosts: inWeek, postsByDay: byDay };
  }, [startMonthPosts, endMonthPosts, week]);

  const greeting = greetingIST();
  const todayStr = todayLabelIST();

  if (statsError && !stats) {
    return (
      <div className="p-6">
        <LoadErrorState title="Could not load the dashboard" error={statsErr} onRetry={() => refetchStats()} />
      </div>
    );
  }
  if (statsLoading || !stats) {
    return <DashboardSkeleton />;
  }

  if (showEmployeeView) {
    return <EmployeeDashboard stats={stats} refetchStats={refetchStats} greeting={greeting} todayStr={todayStr} navigate={navigate} />;
  }

  return (
    <div className="p-6 space-y-6 animated-fade-in text-foreground">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold font-heading">
            {greeting}, {user?.name?.split(" ")[0]} 👋
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">{todayStr}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetchStats()} className="h-8 gap-1.5 text-xs">
            <RefreshCw className="h-3 w-3" /> Refresh
          </Button>
          <Badge variant="outline" className="text-xs font-semibold py-1 px-2.5 gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Live BI Console
          </Badge>
        </div>
      </div>

      {user?.id && <SetupChecklist key={user.id} userId={user.id} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Revenue Collected"
          value={formatINR(stats.revenueCollected?.currentMonth ?? 0)}
          subtext={`${formatINR(stats.revenueCollected?.totalCollected)} total all-time`}
          accentColor="border-l-emerald-500"
          icon={<IndianRupee className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />}
        />
        <StatCard
          label="Outstanding Revenue"
          value={formatINR(stats.outstandingRevenue ?? 0)}
          subtext="From Sent, Unpaid & Overdue Invoices"
          accentColor="border-l-amber-500"
          icon={<Landmark className="h-5 w-5 text-amber-700 dark:text-amber-400" />}
        />
        <StatCard
          label="Quotation Value"
          value={formatINR(stats.quotationValue ?? 0)}
          subtext="Sent quotations waiting for client approval"
          accentColor="border-l-indigo-500"
          icon={<FileCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />}
        />
        <StatCard
          label="Purchase Orders"
          value={stats.purchaseOrders?.total ?? 0}
          subtext={`${stats.purchaseOrders?.pending ?? 0} Pending • ${stats.purchaseOrders?.approved ?? 0} Approved • ${stats.purchaseOrders?.completed ?? 0} Completed`}
          accentColor="border-l-violet-500"
          icon={<ShoppingBag className="h-5 w-5 text-violet-600 dark:text-violet-400" />}
        />
      </div>

      <TasksInReviewAdminSection
        stats={stats}
        navigate={navigate}
        onApproveTask={approveTask}
        onRequestChanges={requestChanges}
        actingTaskIds={actingTaskIds}
      />

      <BusinessSummaryCards stats={stats} />

      <RevenueAndOperationsSection
        chartRange={chartRange}
        setChartRange={setChartRange}
        chartLoading={chartLoading}
        revenueChart={revenueChart}
        stats={stats}
      />

      <PipelineAndHealthSection stats={stats} navigate={navigate} />

      <MonthOverviewAndInsightsSection stats={stats} navigate={navigate} />

      <DeadlinesAndContentSection stats={stats} navigate={navigate} allWeekPosts={allWeekPosts} weekDays={week.days} postsByDay={postsByDay} />
    </div>
  );
}
