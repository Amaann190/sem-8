import { Edit3, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { PRIORITY_CONFIG } from "../task-constants";
import { formatTaskDateTime, formatTaskDay } from "../task-dates";
import { DescriptionTooltip, TaskApprovalBadge } from "../task-shared-ui";
import type { TaskRow } from "../task-types";

interface Props {
  task: TaskRow;
  busy: boolean;
  onEdit: (task: TaskRow) => void;
  onDelete: (task: TaskRow) => void;
}

/** One of the employee's own task requests, with its approval state. Edit / delete only while pending. */
export function EmployeeRequestCard({ task, busy, onEdit, onDelete }: Props) {
  const pc = PRIORITY_CONFIG[task.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
  const isPending = task.approvalStatus === "PENDING";

  const card = (
    <Card className="border border-border bg-card hover:shadow-xs transition-shadow relative">
      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <TaskApprovalBadge status={task.approvalStatus} pendingLabel="Pending Approval" />
              <Badge variant="outline" className={cn("text-xs px-1.5 py-0 uppercase font-semibold", pc.className)}>
                {pc.label}
              </Badge>
            </div>
            <h3 className="text-sm font-semibold leading-snug pt-1 text-foreground">{task.title}</h3>
          </div>

          {/* Edit & Delete actions ONLY on Pending Requests */}
          {isPending && (
            <div className="flex items-center gap-0.5 shrink-0">
              <Button aria-label="Edit request" size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-foreground" onClick={() => onEdit(task)}>
                <Edit3 className="h-3.5 w-3.5" />
              </Button>
              <Button aria-label="Delete request"
                size="icon"
                variant="ghost"
                disabled={busy}
                className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                onClick={() => onDelete(task)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
        </div>

        {task.description && (
          <p className="text-xs text-muted-foreground line-clamp-2 bg-muted/10 p-2 rounded-lg border border-border/20 font-normal">
            {task.description}
          </p>
        )}

        <div className="space-y-1 text-xs text-muted-foreground border-t border-border/40 pt-2">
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
            <p><span className="font-semibold text-foreground">Requested Due Date:</span> {formatTaskDay(task.dueDate, true)}</p>
          )}
          <p><span className="font-semibold text-foreground">Submitted At:</span> {formatTaskDateTime(task.requestedAt)}</p>

          {/* Rejection Remarks display */}
          {task.approvalStatus === "REJECTED" && task.rejectionReason && (
            <div className="mt-2.5 p-2 rounded-lg bg-rose-50/50 dark:bg-rose-950/10 border border-rose-100 dark:border-rose-950 text-rose-700 dark:text-rose-300">
              <span className="font-bold block text-xs uppercase tracking-wider mb-0.5">Rejection remarks:</span>
              {task.rejectionReason}
            </div>
          )}

          {/* Admin approval info */}
          {(task.approvalStatus === "APPROVED" || task.approvalStatus === "MODIFIED") && task.approvedByName && (
            <p className="text-emerald-700 dark:text-emerald-400 font-semibold mt-1">
              Approved by {task.approvedByName} {task.approvedAt ? `on ${formatTaskDateTime(task.approvedAt, false)}` : ""}
            </p>
          )}
        </div>
      </div>
    </Card>
  );

  return <DescriptionTooltip description={task.description}>{card}</DescriptionTooltip>;
}
