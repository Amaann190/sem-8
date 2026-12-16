import { getGetDashboardStatsQueryKey, useGetDashboardStats } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { EmployeeDashboard } from "@/components/dashboard/employee-dashboard";
import { DashboardSkeleton } from "@/components/dashboard/dashboard-admin-sections";
import { greetingIST, todayLabelIST } from "@/components/dashboard/dashboard-time";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import type { EmployeeStats } from "@/components/dashboard/dashboard-types";

export default function EmployeeDashboardPage() {
  const [, navigate] = useLocation();

  const { data: stats, isLoading: statsLoading, isError: statsError, error: statsErr, refetch: refetchStats } = useGetDashboardStats({
    query: {
      queryKey: getGetDashboardStatsQueryKey(),
      refetchInterval: 30_000,
      refetchOnWindowFocus: true,
      refetchOnMount: true,
    },
  });

  if (statsError && !stats) {
    return (
      <div className="p-6">
        <LoadErrorState title="Could not load your dashboard" error={statsErr} onRetry={() => refetchStats()} />
      </div>
    );
  }
  if (statsLoading || !stats) {
    return <DashboardSkeleton />;
  }

  return (
    <EmployeeDashboard
      stats={stats as EmployeeStats}
      refetchStats={refetchStats}
      greeting={greetingIST()}
      todayStr={todayLabelIST()}
      navigate={navigate}
    />
  );
}
