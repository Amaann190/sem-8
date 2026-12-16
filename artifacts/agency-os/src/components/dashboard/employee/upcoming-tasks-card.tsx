import { ArrowRight, CalendarClock, CheckCircle2, Clock, Play, Send, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { MyTask } from "../dashboard-types";
import { DUE_TONE_CLASS, dueLabel } from "./employee-task-stats";
import { PRIORITY_COLOR } from "./priority-colors";
import { clickable } from "@/lib/a11y";

/** Non-completed tasks sorted by due date, with the one-click status moves an employee may make. */
export function UpcomingTasksCard({
  tasks,
  actingTaskIds,
  navigate,
  onUpdateStatus,
}: {
  tasks: MyTask[];
  actingTaskIds: ReadonlySet<string>;
  navigate: (path: string) => void;
  onUpdateStatus: (taskId: string, status: string) => void;
}) {
  return (
    <Card className="xl:col-span-2 bg-card">
      <CardHeader className="pb-3 flex flex-row items-center justify-between">
        <CardTitle className="text-base flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-primary" /> Upcoming Tasks
        </CardTitle>
        <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/employee/tasks")}>
          All Tasks <ArrowRight className="h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent>
        {tasks.length === 0 ? (
          <div className="flex flex-col items-center py-10 text-muted-foreground">
            <CheckCircle2 className="h-10 w-10 mb-2 opacity-20 text-emerald-700 dark:text-emerald-400" />
            <p className="text-sm font-medium">All caught up!</p>
            <p className="text-xs opacity-90 mt-0.5">No pending tasks assigned to you</p>
          </div>
        ) : (
          <div className="space-y-2">
            {tasks.map((task) => {
              const isActing = actingTaskIds.has(task.id);
              const due = dueLabel(task.dueDate);
              const act = (status: string) => (e: React.MouseEvent) => {
                e.stopPropagation();
                onUpdateStatus(task.id, status);
              };
              return (
                <div
                  key={task.id}
                  {...clickable(() => navigate("/employee/tasks"))}
                  className="flex items-center gap-3 p-3 rounded-lg border border-border bg-muted/10 hover:bg-muted/25 transition-all cursor-pointer group"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-foreground truncate group-hover:text-primary transition-colors">{task.title}</p>
                    {task.projectName && <p className="text-xs text-muted-foreground mt-0.5">📁 {task.projectName}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                    {task.status === "TODO" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isActing}
                        className="h-6 text-xs px-2 gap-1 border-blue-500/40 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/20 font-semibold"
                        onClick={act("IN_PROGRESS")}
                        title="Start working on this task"
                      >
                        <Play className="h-2.5 w-2.5 fill-current text-blue-600" /> Start
                      </Button>
                    )}
                    {task.status === "IN_PROGRESS" && (
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          disabled={isActing}
                          className="h-6 text-xs px-2 gap-1 bg-amber-700 hover:bg-amber-800 text-white font-semibold shadow-xs"
                          onClick={act("IN_REVIEW")}
                          title="Send task for manager review"
                        >
                          <Send className="h-2.5 w-2.5" /> Send for Review
                        </Button>
                        <Button
                          size="sm"
                          disabled={isActing}
                          variant="ghost"
                          className="h-6 text-xs px-1.5 gap-0.5 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                          onClick={act("TODO")}
                          title="Started by mistake? Move back to To Do"
                        >
                          <Undo2 className="h-2.5 w-2.5" /> To Do
                        </Button>
                      </div>
                    )}
                    {task.status === "IN_REVIEW" && (
                      <div className="flex items-center gap-1">
                        <Badge className="bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800 text-xs px-1.5 py-0.5 font-semibold gap-1">
                          <Clock className="h-2.5 w-2.5" /> In Review
                        </Badge>
                        <Button
                          size="sm"
                          disabled={isActing}
                          variant="outline"
                          className="h-6 text-xs px-1.5 gap-1 border-amber-400/50 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40 font-semibold"
                          onClick={act("IN_PROGRESS")}
                          title="Sent for review by mistake? Move back to In Progress"
                        >
                          <Undo2 className="h-2.5 w-2.5" /> Resume
                        </Button>
                      </div>
                    )}
                    {task.priority && task.priority !== "NORMAL" && (
                      <Badge variant="outline" className={cn("text-xs px-1.5 py-0 uppercase font-bold", PRIORITY_COLOR[task.priority] ?? "")}>
                        {task.priority}
                      </Badge>
                    )}
                    <span className={cn("text-xs font-semibold whitespace-nowrap", DUE_TONE_CLASS[due.tone])}>{due.text}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
