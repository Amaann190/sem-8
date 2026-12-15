import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Users, AlertTriangle, Clock, ArrowRightLeft } from "lucide-react";

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("agency_token") || localStorage.getItem("token") || "";
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default function WorkloadPage() {
  const qc = useQueryClient();
  const [reassignTaskId, setReassignTaskId] = useState("");
  const [newAssigneeId, setNewAssigneeId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const { data, isLoading } = useQuery<any>({
    queryKey: ["/api/workload/summary"],
    queryFn: async () => {
      const res = await fetch("/api/workload/summary", { headers: authHeaders() });
      if (!res.ok) throw new Error("Failed to load workload summary");
      return res.json();
    },
  });

  const { data: tasks = [] } = useQuery<any[]>({
    queryKey: ["/api/tasks"],
    queryFn: async () => {
      const res = await fetch("/api/tasks", { headers: authHeaders() });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const employees = data?.employees ?? [];

  async function handleReassign() {
    if (!reassignTaskId || !newAssigneeId || !reason.trim()) {
      toast.error("Select a task, new assignee, and enter a recorded reason");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/workload/reassign", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ taskId: reassignTaskId, newAssigneeId, reason }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed to reassign task");
      toast.success("Task reassigned & logged");
      setReassignTaskId("");
      setReason("");
      qc.invalidateQueries({ queryKey: ["/api/workload/summary"] });
      qc.invalidateQueries({ queryKey: ["/api/tasks"] });
    } catch (err: any) {
      toast.error(err?.message || "Failed to reassign task");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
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
            <div className="text-2xl font-bold text-amber-600">{data?.underutilizedCount ?? 0}</div>
            <div className="text-xs text-muted-foreground">Underutilized (&lt;40% capacity)</div>
          </CardContent>
        </Card>
      </div>

      {/* Reassign Task with Recorded Reason */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-primary" /> Reassign Work (Recorded Audit Reason)
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <Label className="text-xs">Task</Label>
            <select
              value={reassignTaskId}
              onChange={(e) => setReassignTaskId(e.target.value)}
              className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
            >
              <option value="">Select active task…</option>
              {tasks.filter((t) => !["DONE", "COMPLETED", "CANCELLED"].includes(t.status)).map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">New Assignee</Label>
            <select
              value={newAssigneeId}
              onChange={(e) => setNewAssigneeId(e.target.value)}
              className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
            >
              <option value="">Select team member…</option>
              {employees.map((e: any) => (
                <option key={e.userId} value={e.userId}>
                  {e.name} ({e.utilizationPct}% load)
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Reassignment Reason *</Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Balancing reel edit deadline"
              className="h-8 text-xs mt-1"
            />
          </div>
          <Button size="sm" className="h-8 text-xs" disabled={busy} onClick={handleReassign}>
            Reassign Task
          </Button>
        </CardContent>
      </Card>

      {/* Team Capacity Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Employee Capacity & Utilization</CardTitle>
          <CardDescription className="text-xs">
            Review current workload before assigning new deliverables.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-8 text-center text-xs text-muted-foreground">Calculating workload…</div>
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
                    <th className="py-2 px-2 text-right">Est / Actual Hrs</th>
                    <th className="py-2 px-2 text-right">Utilization</th>
                    <th className="py-2 px-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {employees.map((e: any, idx: number) => {
                    const isUnassigned = e.activeAssignments === 0 && e.actualHours === 0;
                    const prevHasWork =
                      idx > 0 && (employees[idx - 1].activeAssignments > 0 || employees[idx - 1].actualHours > 0);
                    return (
                      <Fragment key={e.userId}>
                        {isUnassigned && prevHasWork && (
                          <tr className="bg-muted/40">
                            <td colSpan={8} className="py-1.5 px-2 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                              Unassigned / No Active Tasks
                            </td>
                          </tr>
                        )}
                        <tr className={isUnassigned ? "opacity-65 hover:bg-muted/20" : "hover:bg-muted/20"}>
                          <td className="py-2.5 px-2">
                            <div className="font-semibold">{e.name}</div>
                            <div className="text-[11px] text-muted-foreground">{e.department}</div>
                          </td>
                          <td className="py-2.5 px-2"><Badge variant="outline" className="text-[10px]">{e.role}</Badge></td>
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
                              className="text-[10px]"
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
