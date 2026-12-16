import { useState } from "react";
import { format } from "date-fns";
import { ArrowRight, Check, Clock, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ReviewTask } from "../dashboard-types";
import { RevisionRemarksDialog } from "../revision-remarks-dialog";
import { PRIORITY_COLOR } from "./priority-colors";

/** Managers: tasks teammates sent for review. "Revise" asks for a reason that goes to the assignee. */
export function ManagerReviewQueue({
  tasks,
  actingTaskIds,
  navigate,
  onApprove,
  onRequestChanges,
}: {
  tasks: ReviewTask[];
  actingTaskIds: ReadonlySet<string>;
  navigate: (path: string) => void;
  onApprove: (taskId: string) => void;
  onRequestChanges: (taskId: string, reason?: string) => void;
}) {
  const [revisionTask, setRevisionTask] = useState<ReviewTask | null>(null);
  if (tasks.length === 0) return null;

  return (
    <>
      <Card className="bg-card border-amber-500/40 shadow-xs overflow-hidden">
        <CardHeader className="pb-3 bg-amber-500/5 border-b border-amber-500/20 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400">
              <Clock className="h-4 w-4" />
            </div>
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2 text-foreground">
                Tasks Sent for Review
                <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 text-xs font-bold">
                  {tasks.length} awaiting approval
                </Badge>
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">Team members have finished these tasks and submitted them for manager approval.</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/tasks")}>
            All Tasks <ArrowRight className="h-3 w-3" />
          </Button>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {tasks.map((task) => {
              const isActing = actingTaskIds.has(task.id);
              return (
                <div key={task.id} className="p-3.5 rounded-lg border border-border/80 bg-muted/15 hover:bg-muted/30 transition-all space-y-3 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-primary truncate flex items-center gap-1">👤 {task.assigneeName || "Team Member"}</span>
                      {task.priority && (
                        <Badge variant="outline" className={cn("text-xs px-1.5 py-0 uppercase font-bold", PRIORITY_COLOR[task.priority] ?? "")}>
                          {task.priority}
                        </Badge>
                      )}
                    </div>
                    <h4 className="text-sm font-bold text-foreground leading-snug line-clamp-2">{task.title}</h4>
                    {task.projectName && <p className="text-xs text-muted-foreground">📁 {task.projectName}</p>}
                    {task.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2 bg-background/60 p-2 rounded border border-border/40">{task.description}</p>
                    )}
                  </div>

                  <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{task.dueDate ? `Due ${format(new Date(task.dueDate), "dd MMM")}` : "No due date"}</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isActing}
                        className="h-7 text-xs px-2 text-amber-700 dark:text-amber-400 hover:text-amber-700 hover:bg-amber-50 dark:hover:bg-amber-950/20 font-semibold"
                        onClick={() => setRevisionTask(task)}
                        title="Request changes / Send back to In Progress"
                      >
                        <Undo2 className="h-3 w-3 mr-1" /> Revise
                      </Button>
                      <Button
                        size="sm"
                        disabled={isActing}
                        className="h-7 text-xs px-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold shadow-xs"
                        onClick={() => onApprove(task.id)}
                        title="Approve task & mark as Done"
                      >
                        <Check className="h-3 w-3 mr-1" /> Approve
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <RevisionRemarksDialog
        task={revisionTask}
        requireReason
        onCancel={() => setRevisionTask(null)}
        onConfirm={(task, reason) => {
          onRequestChanges(task.id, reason);
          setRevisionTask(null);
        }}
      />
    </>
  );
}
