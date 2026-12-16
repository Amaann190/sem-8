import { useQuery } from "@tanstack/react-query";
import { apiJson } from "@/lib/api-fetch";
import { WORK_REPORTS_KEY } from "@/components/reports/use-work-reports";
import type { WorkReport } from "@/components/reports/report-types";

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
  access: { invoices: boolean; quotations: boolean; purchaseOrders: boolean },
) {
  const attendanceToday = useQuery<TodayAttendance>({
    queryKey: ["/api/attendance/today"],
    queryFn: () => apiJson<TodayAttendance>("/api/attendance/today"),
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
  });

  const myWorkReports = useQuery<WorkReport[]>({
    queryKey: [...WORK_REPORTS_KEY, "mine", userId],
    queryFn: async () => {
      const rows = await apiJson<WorkReport[]>("/api/work-reports");
      return (Array.isArray(rows) ? rows : []).filter((r) => r.userId === userId);
    },
    enabled: !!userId,
    refetchInterval: 30_000,
  });

  const myLeaves = useQuery<MyLeave[]>({
    queryKey: ["/api/leaves", "mine", userId],
    queryFn: async () => {
      const rows = await apiJson<MyLeave[]>(`/api/leaves?userId=${encodeURIComponent(String(userId))}`);
      return (Array.isArray(rows) ? rows : []).filter((l) => l.userId === userId);
    },
    enabled: !!userId,
    refetchInterval: 30_000,
  });

  const unreadNotifications = useQuery<{ unreadCount?: number }>({
    queryKey: ["/api/notifications", "unread-count"],
    queryFn: () => apiJson<{ unreadCount?: number }>("/api/notifications"),
    refetchInterval: 15_000,
  });

  const financeSummary = useQuery<FinanceSummary>({
    queryKey: ["/api/invoices/financial-summary"],
    queryFn: () => apiJson<FinanceSummary>("/api/invoices/financial-summary"),
    enabled: access.invoices,
    refetchInterval: 60_000,
  });

  const purchaseOrders = useQuery<unknown[]>({
    queryKey: ["/api/purchase-orders", "dashboard-count"],
    queryFn: () => apiJson<unknown[]>("/api/purchase-orders"),
    enabled: access.purchaseOrders,
    refetchInterval: 60_000,
  });

  const quotations = useQuery<unknown[]>({
    queryKey: ["/api/quotations", "dashboard-count"],
    queryFn: () => apiJson<unknown[]>("/api/quotations"),
    enabled: access.quotations,
    refetchInterval: 60_000,
  });

  return { attendanceToday, myWorkReports, myLeaves, unreadNotifications, financeSummary, purchaseOrders, quotations };
}
