import { CheckSquare, Edit3 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { PRIORITY_CONFIG } from "../task-constants";
import { formatTaskDateTime, formatTaskDay } from "../task-dates";
import { DescriptionTooltip, TaskApprovalBadge } from "../task-shared-ui";
import type { TaskRow } from "../task-types";

interface Props {
  tasks: TaskRow[];
  onEdit: (task: TaskRow) => void;
}

/** "My Requests Tracker": tasks the signed-in admin or manager requested or created. */
export function AdminRequestsTracker({ tasks, onEdit }: Props) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" id="admin-requests-tracker-view">
      {tasks.map((task) => {
        const pc = PRIORITY_CONFIG[task.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
        return (
          <DescriptionTooltip key={task.id} description={task.description}>
            <Card className="border border-border bg-card hover:shadow-xs transition-shadow relative">
              <div className="p-4 pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <TaskApprovalBadge status={task.approvalStatus} />
                      <Badge variant="outline" className={cn("text-xs px-1.5 py-0.5", pc.className)}>
                        {pc.label}
                      </Badge>
                    </div>
                    <h3 className="text-sm font-semibold leading-snug pt-1">{task.title}</h3>
                  </div>
                  <Button aria-label="Edit request"
                    size="icon" variant="ghost"
                    className="h-7 w-7 text-muted-foreground hover:text-foreground shrink-0"
                    onClick={() => onEdit(task)}
                    data-testid={`edit-request-btn-${task.id}`}
                  >
                    <Edit3 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              <CardContent className="p-4 pt-0 space-y-2.5 text-xs">
                {task.description && (
                  <p className="text-muted-foreground line-clamp-2 bg-muted/30 p-2 rounded border border-border/20 font-normal">
                    {task.description}
                  </p>
                )}
                <div className="space-y-1 text-xs text-muted-foreground">
                  {task.projectName && (
                    <p className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-foreground">Project:</span> {task.projectName}
                      {task.subprojectName && (
                        <span className="text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded font-medium text-xs">
                          ↳ {task.subprojectName}
                        </span>
                      )}
                    </p>
                  )}
                  {task.dueDate && (
                    <p><span className="font-semibold text-foreground">Due Date:</span> {formatTaskDay(task.dueDate, true)}</p>
                  )}
                  <p><span className="font-semibold text-foreground">Requested At:</span> {formatTaskDateTime(task.requestedAt)}</p>
                  {task.approvalStatus === "REJECTED" && task.rejectionReason && (
                    <div className="mt-2 p-2 rounded bg-rose-50/50 dark:bg-rose-950/10 border border-rose-100 text-rose-700 dark:text-rose-300">
                      <span className="font-bold block text-xs uppercase tracking-wider mb-0.5">Rejection remarks:</span>
                      {task.rejectionReason}
                    </div>
                  )}
                  {(task.approvalStatus === "APPROVED" || task.approvalStatus === "MODIFIED") && task.approvedByName && (
                    <p className="text-emerald-700 dark:text-emerald-400 font-semibold mt-1">
                      Approved by {task.approvedByName} {task.approvedAt ? `on ${formatTaskDateTime(task.approvedAt, false)}` : ""}
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>
          </DescriptionTooltip>
        );
      })}
      {tasks.length === 0 && (
        <div className="col-span-full flex flex-col items-center justify-center py-12 text-muted-foreground bg-muted/10 rounded-xl border border-dashed">
          <CheckSquare className="h-8 w-8 mb-2 opacity-55" />
          <p className="text-sm font-medium">No requests tracked.</p>
        </div>
      )}
    </div>
  );
}
