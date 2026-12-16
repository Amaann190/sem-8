import { ChevronDown, ChevronUp, Edit3 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { isCompletedTask } from "../task-constants";
import { isDueToday, isOverdueTask } from "../task-dates";
import type { TeamMemberWorkload } from "../task-filters";
import type { TaskRow, TaskUser } from "../task-types";

interface Props {
  member: TeamMemberWorkload<TaskUser>;
  today: string;
  expanded: boolean;
  onToggle: () => void;
  onEditTask: (task: TaskRow) => void;
}

/** One person in the Team Workload matrix: counts, completion bar and (expanded) their task list. */
export function AdminTeamMemberCard({ member, today, expanded, onToggle, onEditTask }: Props) {
  const hasActiveWork = member.todayTasks.length > 0 || member.pendingTasks.length > 0;

  return (
    <Card
      className={cn(
        "border transition-all bg-card overflow-hidden shadow-2xs hover:border-primary/40",
        member.overdueTasks.length > 0 ? "border-rose-300 dark:border-rose-900/50" : "border-border",
      )}
    >
      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-primary/10 text-primary font-bold flex items-center justify-center text-sm shrink-0 border border-primary/20">
              {member.user.name?.split(" ").map((n) => n[0]).join("").substring(0, 2).toUpperCase() || "U"}
            </div>
            <div className="min-w-0">
              <h4 className="font-bold text-sm text-foreground truncate">{member.user.name}</h4>
              <p className="text-xs text-muted-foreground truncate">{member.user.email}</p>
              <div className="flex items-center gap-1.5 mt-1">
                <Badge variant="outline" className="text-xs px-1.5 py-0 font-medium">
                  {member.user.systemRole || member.user.role || "Team Member"}
                </Badge>
                {member.user.department && (
                  <span className="text-xs text-muted-foreground">• {member.user.department}</span>
                )}
              </div>
            </div>
          </div>

          <Badge
            className={cn(
              "text-xs px-2 py-0.5 font-bold shrink-0",
              member.todayTasks.length > 0
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                : hasActiveWork
                ? "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
            )}
          >
            {member.todayTasks.length > 0
              ? `${member.todayTasks.length} Due Today`
              : hasActiveWork
              ? `${member.pendingTasks.length} Active`
              : "All Done"}
          </Badge>
        </div>

        {/* Stat counts bar */}
        <div className="grid grid-cols-4 gap-1.5 pt-2 border-t text-center">
          <div className="p-1.5 rounded bg-muted/40">
            <span className="text-xs text-muted-foreground block">Today</span>
            <span className={cn("text-xs font-bold", member.todayTasks.length > 0 ? "text-amber-700 dark:text-amber-400 font-extrabold" : "text-foreground")}>
              {member.todayTasks.length}
            </span>
          </div>
          <div className="p-1.5 rounded bg-muted/40">
            <span className="text-xs text-muted-foreground block">Pending</span>
            <span className="text-xs font-bold text-foreground">{member.pendingTasks.length}</span>
          </div>
          <div className="p-1.5 rounded bg-muted/40">
            <span className="text-xs text-muted-foreground block">Overdue</span>
            <span className={cn("text-xs font-bold", member.overdueTasks.length > 0 ? "text-rose-700 dark:text-rose-400 font-extrabold" : "text-foreground")}>
              {member.overdueTasks.length}
            </span>
          </div>
          <div className="p-1.5 rounded bg-muted/40">
            <span className="text-xs text-muted-foreground block">Done</span>
            <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">{member.completedTasks.length}</span>
          </div>
        </div>

        {/* Completion Progress Bar */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Task Completion</span>
            <span className="font-bold">{member.completionRate}%</span>
          </div>
          <div className="h-1.5 w-full bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all duration-300"
              style={{ width: `${member.completionRate}%` }}
            />
          </div>
        </div>

        <Button
          variant="ghost"
          size="sm"
          onClick={onToggle}
          className="w-full h-7 text-xs text-muted-foreground hover:text-foreground justify-between px-2 pt-1 border-t"
        >
          <span>{expanded ? "Hide Assigned Tasks" : `View Assigned Tasks (${member.tasks.length})`}</span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {expanded && (
        <div className="bg-muted/20 border-t p-3 space-y-2 max-h-60 overflow-y-auto">
          {member.tasks.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-2">No tasks assigned.</p>
          ) : (
            member.tasks.map((t) => {
              const dueToday = !isCompletedTask(t.status) && isDueToday(t.dueDate, today);
              const overdue = isOverdueTask(t, today);
              return (
                <div
                  key={t.id}
                  className={cn(
                    "p-2 rounded-lg border bg-card text-xs flex items-center justify-between gap-2 hover:border-primary/40 transition-colors",
                    dueToday && "border-amber-400 bg-amber-500/5",
                    overdue && "border-rose-400 bg-rose-500/5",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 mb-0.5">
                      <Badge variant="outline" className="text-xs px-1 py-0">{t.status}</Badge>
                      <Badge variant="secondary" className="text-xs px-1 py-0">{t.priority}</Badge>
                      {dueToday && (
                        <span className="text-xs text-amber-800 font-bold bg-amber-100 dark:bg-amber-950/40 px-1 rounded">
                          Due Today
                        </span>
                      )}
                    </div>
                    <p className="font-semibold text-foreground truncate">{t.title}</p>
                    {t.projectName && (
                      <div className="flex items-center gap-1.5 truncate">
                        <p className="text-xs text-muted-foreground truncate">{t.projectName}</p>
                        {t.subprojectName && <span className="text-xs text-primary truncate">↳ {t.subprojectName}</span>}
                      </div>
                    )}
                  </div>

                  <Button aria-label="Edit / Reassign Task"
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6 text-muted-foreground hover:text-foreground shrink-0"
                    onClick={() => onEditTask(t)}
                    title="Edit / Reassign Task"
                  >
                    <Edit3 className="h-3 w-3" />
                  </Button>
                </div>
              );
            })
          )}
        </div>
      )}
    </Card>
  );
}
