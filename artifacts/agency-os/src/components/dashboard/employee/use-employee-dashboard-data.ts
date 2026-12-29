import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJson } from "@/lib/api-fetch";
import { WORK_REPORTS_KEY } from "@/components/reports/use-work-reports";
import type { WorkReport } from "@/components/reports/report-types";
import type { ActivityEntry } from "../dashboard-types";

export interface TodayAttendance {
  checkedIn?: boolean;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  status?: string | null;
}

export interface MyLeave {
  id: string;
  userId: string;
  status: string;
}

export interface FinanceSummary {
  totalInvoices?: number;
}

/**
 * Everything the employee dashboard reads outside the dashboard stats call.
 * Reports and leaves are the signed-in user's own: managers get every report from the work-reports
 * endpoint, and non-employee roles get every leave from the leaves endpoint, so both are scoped here
 * (leaves by `userId`, reports by filtering on the owner) and the query keys carry the user id.
 */
export function useEmployeeDashboardData(
  userId: string | undefined,
  access: { tasks: boolean; invoices: boolean; quotations: boolean; purchaseOrders: boolean },
) {
  const qc = useQueryClient();
  // The notifications bell is the one notification poller; it broadcasts each fresh list and this card reuses it.
  useEffect(() => {
    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ unreadCount?: number } | undefined>).detail;
      if (detail && typeof detail.unreadCount === "number") {
        qc.setQueryData(["/api/notifications", "unread-count"], { unreadCount: detail.unreadCount });
      }
    };
    window.addEventListener("agency_notifications_updated", onUpdated);
    return () => window.removeEventListener("agency_notifications_updated", onUpdated);
  }, [qc]);

  const attendanceToday = useQuery<TodayAttendance>({
    queryKey: ["/api/attendance/today"],
    queryFn: () => apiJson<TodayAttendance>("/api/attendance/today"),
    // Check-in state matters when the user comes back to the tab, so it refreshes on focus instead of a 10 s poll.
    refetchOnWindowFocus: true,
  });

  const myWorkReports = useQuery<WorkReport[]>({
    queryKey: [...WORK_REPORTS_KEY, "mine", userId],
    queryFn: async () => {
      const rows = await apiJson<WorkReport[]>("/api/work-reports");
      return (Array.isArray(rows) ? rows : []).filter((r) => r.userId === userId);
    },
    enabled: !!userId,
  });

  const myLeaves = useQuery<MyLeave[]>({
    queryKey: ["/api/leaves", "mine", userId],
    queryFn: async () => {
      const rows = await apiJson<MyLeave[]>(`/api/leaves?userId=${encodeURIComponent(String(userId))}`);
      return (Array.isArray(rows) ? rows : []).filter((l) => l.userId === userId);
    },
    enabled: !!userId,
  });

  const recentActivity = useQuery<ActivityEntry[]>({
    queryKey: ["/api/dashboard/recent-activity", userId],
    queryFn: () => apiJson<ActivityEntry[]>("/api/dashboard/recent-activity"),
    enabled: !!userId && access.tasks,
  });

  const unreadNotifications = useQuery<{ unreadCount?: number }>({
    queryKey: ["/api/notifications", "unread-count"],
    queryFn: () => apiJson<{ unreadCount?: number }>("/api/notifications?limit=1&withTotal=false"),
  });

  const financeSummary = useQuery<FinanceSummary>({
    queryKey: ["/api/invoices/financial-summary"],
    queryFn: () => apiJson<FinanceSummary>("/api/invoices/financial-summary"),
    enabled: access.invoices,
  });

  const purchaseOrders = useQuery<unknown[]>({
    queryKey: ["/api/purchase-orders", "dashboard-count"],
    queryFn: () => apiJson<unknown[]>("/api/purchase-orders"),
    enabled: access.purchaseOrders,
  });

  const quotations = useQuery<unknown[]>({
    queryKey: ["/api/quotations", "dashboard-count"],
    queryFn: () => apiJson<unknown[]>("/api/quotations"),
    enabled: access.quotations,
  });

  return { attendanceToday, myWorkReports, myLeaves, recentActivity, unreadNotifications, financeSummary, purchaseOrders, quotations };
}
