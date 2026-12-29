import { Fragment, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getListTasksQueryKey, useListTasks } from "@workspace/api-client-react";
import { toast } from "sonner";
import { useAuth } from "@/App";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Users, AlertTriangle, AlertCircle, Clock, ArrowRightLeft } from "lucide-react";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { canManageTaskWorkspaceForUser } from "@/lib/permissions";
import { isCompletedTask } from "@/components/tasks/task-constants";
import { approvedTasks } from "@/components/tasks/task-filters";
import type { TaskRow } from "@/components/tasks/task-types";

interface WorkloadEmployee {
  userId: string;
  name: string;
  department?: string | null;
  role?: string | null;
  activeAssignments: number;
  pendingTasks: number;
  overdueTasks: number;
  estimatedHours: number;
  actualHours: number;
  utilizationPct: number;
  loadStatus: "OVERLOADED" | "UNDERUTILIZED" | "BALANCED" | string;
}

interface WorkloadSummary {
  employees: WorkloadEmployee[];
  overloadedCount: number;
  underutilizedCount: number;
}

const SUMMARY_KEY = ["/api/workload/summary"] as const;

export default function WorkloadPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  // Only managers can reassign (the server answers 403 to everyone else), so only they see the form.
  const canReassign = canManageTaskWorkspaceForUser(user);
  const taskFieldId = useId();
  const assigneeFieldId = useId();
  const [reassignTaskId, setReassignTaskId] = useState("");
  const [newAssigneeId, setNewAssigneeId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const { data, isLoading, isError, error, refetch } = useQuery<WorkloadSummary>({
    queryKey: SUMMARY_KEY,
    queryFn: () => apiJson<WorkloadSummary>("/api/workload/summary"),
  });

  const { data: taskData, isError: tasksFailed } = useListTasks({ query: { queryKey: getListTasksQueryKey(), enabled: canReassign } });
  // Only approved, unfinished tasks can be reassigned (pending and rejected requests are not real work yet).
  const reassignable = useMemo(
    () => approvedTasks((taskData ?? []) as TaskRow[]).filter((t) => !isCompletedTask(t.status) && t.status !== "CANCELLED"),
    [taskData],
  );

  const employees = data?.employees ?? [];

  async function handleReassign() {
    if (busy) return;
    if (!reassignTaskId || !newAssigneeId || !reason.trim()) {
      toast.error("Select a task, new assignee, and enter a recorded reason");
      return;
    }
    setBusy(true);
    try {
      await apiJson("/api/workload/reassign", {
        method: "POST",
        body: { taskId: reassignTaskId, newAssigneeId, reason: reason.trim() },
      });
      toast.success("Task reassigned & logged");
      setReassignTaskId("");
      setNewAssigneeId("");
      setReason("");
      qc.invalidateQueries({ queryKey: SUMMARY_KEY });
      qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to reassign task"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Users className="h-6 w-6 text-primary" /> Agency Resource & Workload Management
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Track employee capacity, active assignments, estimated vs. actual hours, and reassign work with recorded reasons.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="text-2xl font-bold">{employees.length}</div>
            <div className="text-xs text-muted-foreground">Active Team Members</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-2xl font-bold text-destructive">{data?.overloadedCount ?? 0}</div>
            <div className="text-xs text-muted-foreground">Overloaded (&gt;100% capacity)</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-2xl font-bold text-amber-700 dark:text-amber-400">{data?.underutilizedCount ?? 0}</div>
            <div className="text-xs text-muted-foreground">Underutilized (&lt;40% capacity)</div>
          </CardContent>
        </Card>
      </div>

      {/* Reassign Task with Recorded Reason */}
      {canReassign && (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-primary" /> Reassign Work (Recorded Audit Reason)
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <Field id={taskFieldId} label="Task" className="space-y-0" labelClassName="text-xs">
            <select id={taskFieldId}
              value={reassignTaskId}
              onChange={(e) => setReassignTaskId(e.target.value)}
              className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
            >
              <option value="">Select active task…</option>
              {reassignable.map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </Field>
          <Field id={assigneeFieldId} label="New Assignee" className="space-y-0" labelClassName="text-xs">
            <select id={assigneeFieldId}
              value={newAssigneeId}
              onChange={(e) => setNewAssigneeId(e.target.value)}
              className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
            >
              <option value="">Select team member…</option>
              {employees.map((e) => (
                <option key={e.userId} value={e.userId}>
                  {e.name} ({e.utilizationPct}% load)
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reassignment Reason" required className="space-y-0" labelClassName="text-xs">
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Balancing reel edit deadline"
              className="h-8 text-xs mt-1"
            />
          </Field>
          <Button size="sm" className="h-8 text-xs" disabled={busy} onClick={handleReassign}>
            Reassign Task
          </Button>
          {tasksFailed && (
            <p className="sm:col-span-4 text-xs text-destructive flex items-center gap-1.5">
              <AlertCircle className="h-3.5 w-3.5" /> The task list could not be loaded, so no tasks can be picked.
            </p>
          )}
        </CardContent>
      </Card>
      )}

      {/* Team Capacity Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Employee Capacity & Utilization</CardTitle>
          <CardDescription className="text-xs">
            Open work only, including co-assigned tasks (shared hours are split). A task without an estimate counts
            as 2 hours. Utilization is all open estimated hours against one week of capacity; logged hours are all time.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-8 text-center text-xs text-muted-foreground">Calculating workload…</div>
          ) : isError ? (
            <div role="alert" className="py-8 flex flex-col items-center gap-2 text-center">
              <AlertCircle className="h-6 w-6 text-destructive" />
              <p className="text-xs font-semibold">Could not load the workload summary</p>
              <p className="text-xs text-muted-foreground">{errorMessage(error, "Please try again.")}</p>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void refetch()}>Try again</Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="py-2 px-2 text-left">Team Member</th>
                    <th className="py-2 px-2 text-left">Role</th>
                    <th className="py-2 px-2 text-right">Active</th>
                    <th className="py-2 px-2 text-right">Pending</th>
                    <th className="py-2 px-2 text-right">Overdue</th>
                    <th className="py-2 px-2 text-right">Open Est. / Logged (all time)</th>
                    <th className="py-2 px-2 text-right">Utilization</th>
                    <th className="py-2 px-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {employees.map((e, idx) => {
                    const isUnassigned = e.activeAssignments === 0 && e.actualHours === 0;
                    const prevHasWork =
                      idx > 0 && (employees[idx - 1].activeAssignments > 0 || employees[idx - 1].actualHours > 0);
                    return (
                      <Fragment key={e.userId}>
                        {isUnassigned && prevHasWork && (
                          <tr className="bg-muted/40">
                            <td colSpan={8} className="py-1.5 px-2 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                              Unassigned / No Active Tasks
                            </td>
                          </tr>
                        )}
                        <tr className={isUnassigned ? "opacity-65 hover:bg-muted/20" : "hover:bg-muted/20"}>
                          <td className="py-2.5 px-2">
                            <div className="font-semibold">{e.name}</div>
                            <div className="text-xs text-muted-foreground">{e.department}</div>
                          </td>
                          <td className="py-2.5 px-2"><Badge variant="outline" className="text-xs">{e.role}</Badge></td>
                          <td className="py-2.5 px-2 text-right font-mono">{e.activeAssignments}</td>
                          <td className="py-2.5 px-2 text-right font-mono">{e.pendingTasks}</td>
                          <td className="py-2.5 px-2 text-right font-mono">
                            {e.overdueTasks > 0 ? <span className="text-destructive font-bold flex items-center justify-end gap-1"><AlertTriangle className="h-3 w-3" />{e.overdueTasks}</span> : 0}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono">
                            <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3 text-muted-foreground" /> {e.estimatedHours}h / {e.actualHours}h</span>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono font-semibold">{e.utilizationPct}%</td>
                          <td className="py-2.5 px-2 text-right">
                            <Badge
                              variant={
                                isUnassigned
                                  ? "outline"
                                  : e.loadStatus === "OVERLOADED"
                                  ? "destructive"
                                  : e.loadStatus === "UNDERUTILIZED"
                                  ? "secondary"
                                  : "default"
                              }
                              className="text-xs"
                            >
                              {isUnassigned ? "NO TASKS" : e.loadStatus}
                            </Badge>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
