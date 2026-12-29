import { useLocation } from "wouter";
import { AlertTriangle, Clock, ShieldAlert, Users } from "lucide-react";
import type { AgencyMetrics, ClientMetric, EmployeeMetric, LiveData } from "./types";

export function DailyOpsLiveTab({ liveData, loading }: { liveData?: LiveData | null; loading: boolean }) {
  const [, setLocation] = useLocation();
  const agency: AgencyMetrics = liveData?.agencyMetrics || {};
  const employees: EmployeeMetric[] = liveData?.employeeMetrics || [];
  const clients: ClientMetric[] = liveData?.clientMetrics || [];
  return (
    <div className="space-y-6">
          {/* Agency KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: "Completed Today", value: agency.completedToday ?? 0, tone: "text-emerald-700 dark:text-emerald-400" },
              { label: "In Progress", value: agency.inProgress ?? 0, tone: "text-info" },
              { label: "Overdue at Cutoff", value: agency.overdueAtCutoff ?? 0, tone: "text-destructive" },
              { label: "Blocked", value: agency.blocked ?? 0, tone: "text-amber-700 dark:text-amber-400" },
              { label: "Missing Owner", value: agency.missingOwner ?? 0, tone: "text-purple-600 dark:text-purple-400" },
            ].map((k) => (
              <div key={k.label} className="bg-card p-4 rounded-xl border">
                <div className="text-xs text-muted-foreground">{k.label}</div>
                <div className={`text-2xl font-bold mt-1 ${k.tone}`}>{loading ? "…" : k.value}</div>
              </div>
            ))}
          </div>

          {/* Source Metadata Notice */}
          {(liveData?.sourceMetadata?.tasksWithoutEventHistory ?? 0) > 0 && (
            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>{liveData?.sourceMetadata?.historyCoverageNote}</span>
            </div>
          )}

          {/* Employee-wise Activity */}
          <div className="bg-card rounded-xl border overflow-hidden">
            <div className="p-4 border-b flex items-center justify-between">
              <h2 className="font-semibold flex items-center gap-2">
                <Users className="h-4 w-4" /> Employee-Wise Activity (Management Only)
              </h2>
              <span className="text-xs text-muted-foreground">Distinguishes completed-by vs assigned-to</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-3">Employee</th>
                    <th className="text-left p-3">Dept</th>
                    <th className="text-right p-3">Done By Emp</th>
                    <th className="text-right p-3">In Progress</th>
                    <th className="text-right p-3">Pending</th>
                    <th className="text-right p-3">Overdue</th>
                    <th className="text-right p-3">Blocked</th>
                    <th className="text-right p-3">Approvals</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {employees.map((e) => (
                    <tr key={e.employeeId} className="hover:bg-muted/30">
                      <td className="p-3 font-medium">{e.employeeName}</td>
                      <td className="p-3 text-muted-foreground">{e.department}</td>
                      <td className="p-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">{e.completedByEmployeeToday}</td>
                      <td className="p-3 text-right">{e.inProgress}</td>
                      <td className="p-3 text-right">{e.pending}</td>
                      <td className="p-3 text-right text-destructive font-medium">{e.overdue}</td>
                      <td className="p-3 text-right text-amber-700 dark:text-amber-400 font-medium">{e.blocked}</td>
                      <td className="p-3 text-right">{e.awaitingApproval}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Overdue & Missing Owner drilldown */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border p-4 space-y-2">
              <h3 className="font-semibold text-sm flex items-center gap-1.5 text-destructive">
                <Clock className="h-4 w-4" /> Overdue Tasks at Cutoff
              </h3>
              {(agency.overdueTaskItems || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No overdue tasks at cutoff.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {agency.overdueTaskItems?.map((t) => (
                    <li key={t.id} className="flex items-center justify-between p-2 rounded bg-muted/40">
                      <button onClick={() => setLocation("/tasks")} className="link-hit font-medium hover:underline text-left">
                        {t.title}
                      </button>
                      <span className="text-muted-foreground">{t.assigneeName}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-card rounded-xl border p-4 space-y-2">
              <h3 className="font-semibold text-sm flex items-center gap-1.5 text-purple-600 dark:text-purple-400">
                <ShieldAlert className="h-4 w-4" /> Missing Task Owners
              </h3>
              {(agency.unassignedTaskItems || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">All active tasks have owners.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {agency.unassignedTaskItems?.map((t) => (
                    <li key={t.id} className="flex items-center justify-between p-2 rounded bg-muted/40">
                      <button onClick={() => setLocation("/tasks")} className="link-hit font-medium hover:underline text-left">
                        {t.title}
                      </button>
                      <span className="text-muted-foreground">{t.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Client-wise Progress */}
          <div className="bg-card rounded-xl border overflow-hidden">
            <div className="p-4 border-b">
              <h2 className="font-semibold">Client-Wise Deliverable Progress</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-3">Client</th>
                    <th className="text-right p-3">Active Projects</th>
                    <th className="text-right p-3">Completed Today</th>
                    <th className="text-right p-3">Remaining</th>
                    <th className="text-right p-3">Overdue</th>
                    <th className="text-right p-3">Approvals</th>
                    <th className="text-right p-3">Content Published</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {clients.map((c) => (
                    <tr key={c.clientId} className="hover:bg-muted/30">
                      <td className="p-3 font-medium">{c.clientName}</td>
                      <td className="p-3 text-right">{c.activeProjects}</td>
                      <td className="p-3 text-right text-emerald-700 dark:text-emerald-400 font-semibold">{c.completedToday}</td>
                      <td className="p-3 text-right">{c.remainingTasks}</td>
                      <td className="p-3 text-right text-destructive">{c.overdueDeliverables}</td>
                      <td className="p-3 text-right">{c.pendingApprovals}</td>
                      <td className="p-3 text-right">
                        {c.contentPublished}/{c.contentTotal}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
    </div>
  );
}
