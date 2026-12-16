import { Calendar, CheckSquare, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { PRIORITY_CONFIG } from "../task-constants";
import { formatTaskDateTime, formatTaskDay } from "../task-dates";
import type { TaskRow } from "../task-types";

interface Props {
  tasks: TaskRow[];
  busy: boolean;
  onModify: (task: TaskRow) => void;
  onReject: (task: TaskRow) => void;
  onApprove: (task: TaskRow) => void;
  onDelete: (task: TaskRow) => void;
}

/** "Approval Queue": task requests waiting for a manager's decision. */
export function AdminApprovalQueue({ tasks, busy, onModify, onReject, onApprove, onDelete }: Props) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" id="admin-pending-requests-view">
      {tasks.map((task) => {
        const pc = PRIORITY_CONFIG[task.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
        return (
          <Card key={task.id} className="border border-amber-200 dark:border-amber-950/40 bg-amber-50/10 dark:bg-amber-950/5 hover:shadow-xs transition-shadow">
            <div className="p-4 pb-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-200 uppercase text-xs tracking-wider px-1.5 py-0.5 font-bold dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
                      {task.approvalStatus === "MANAGER_APPROVED" ? "Manager Approved" : "Pending Approval"}
                    </Badge>
                    {task.priority && (
                      <Badge variant="outline" className={cn("text-xs px-1.5 py-0.5 font-semibold", pc.className)}>
                        {pc.label}
                      </Badge>
                    )}
                  </div>
                  <h3 className="text-base font-semibold leading-snug pt-1">{task.title}</h3>
                </div>
                <Button aria-label="Delete task"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                  onClick={() => onDelete(task)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <CardContent className="p-4 pt-0 space-y-3">
              {task.description && (
                <p className="text-sm text-muted-foreground line-clamp-3 bg-muted/30 p-2.5 rounded-lg border border-border/30 font-normal">
                  {task.description}
                </p>
              )}
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs border-t border-border/40 pt-3">
                <div>
                  <span className="text-muted-foreground block font-medium">Requested By</span>
                  <span className="font-semibold text-foreground">{task.requestedByName || "Unknown"}</span>
                  {task.requestedByEmail && <span className="text-xs text-muted-foreground block truncate">{task.requestedByEmail}</span>}
                </div>
                <div>
                  <span className="text-muted-foreground block font-medium">Requested Date</span>
                  <span className="font-semibold text-foreground">{formatTaskDateTime(task.requestedAt)}</span>
                </div>
                {task.projectName && (
                  <div className="col-span-2 mt-1">
                    <span className="text-muted-foreground block font-medium">Project</span>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-foreground">{task.projectName}</span>
                      {task.subprojectName && (
                        <span className="text-xs text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded font-medium">
                          ↳ {task.subprojectName}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                {task.dueDate && (
                  <div className="col-span-2 mt-1 flex items-center gap-1">
                    <Calendar className="h-3 w-3 text-muted-foreground" />
                    <span className="text-muted-foreground font-medium">Due Date:</span>
                    <span className="font-semibold text-foreground">{formatTaskDay(task.dueDate, true)}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-3 border-t border-border/40 flex-wrap justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onModify(task)}
                  className="text-xs h-8 px-2.5 hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-blue-950/20"
                >
                  Modify & Approve
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onReject(task)}
                  className="text-xs h-8 px-2.5 text-rose-700 hover:bg-rose-50 border-rose-200 hover:border-rose-300 dark:text-rose-400 dark:hover:bg-rose-950/20"
                >
                  Reject
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => onApprove(task)}
                  className="text-xs h-8 px-3 bg-emerald-700 hover:bg-emerald-800 text-white dark:bg-emerald-700 dark:hover:bg-emerald-800 font-medium"
                >
                  Approve
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
      {tasks.length === 0 && (
        <div className="col-span-full flex flex-col items-center justify-center py-12 text-muted-foreground bg-muted/10 rounded-xl border border-dashed">
          <CheckSquare className="h-8 w-8 mb-2 opacity-55" />
          <p className="text-sm font-medium">All caught up! No pending requests to review.</p>
        </div>
      )}
    </div>
  );
}
