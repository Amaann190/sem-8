import type { LiveData } from "./types";

/** An empty string means no filter. */
export interface LiveFilters { employeeId: string; department: string; clientId: string }

/**
 * Narrow the employee and client tables on the screen. Same rules as the filter parameters of GET /api/daily-ops/live:
 * whole department name in any letter case, exact ids. The agency figures always stay agency-wide.
 */
export function filterLiveData(data: LiveData, { employeeId, department, clientId }: LiveFilters): LiveData {
  const wanted = department.toLowerCase();
  return {
    ...data,
    employeeMetrics: data.employeeMetrics?.filter(
      (e) => (!employeeId || e.employeeId === employeeId) && (!department || String(e.department || "").toLowerCase() === wanted),
    ),
    clientMetrics: data.clientMetrics?.filter((c) => !clientId || c.clientId === clientId),
  };
}
