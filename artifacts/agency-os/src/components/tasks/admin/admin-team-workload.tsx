import { AlertTriangle, Bell, Calendar, CheckCircle2, Clock, Edit3, User, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { isCompletedTask } from "../task-constants";
import { formatTaskDay, isDueToday, isOverdueTask } from "../task-dates";
import type { TeamMemberWorkload } from "../task-filters";
import type { TaskRow, TaskUser, TeamTaskFilter } from "../task-types";
import { AdminTeamMemberCard } from "./admin-team-member-card";

interface Props {
  members: TeamMemberWorkload<TaskUser>[];
  /** The three company-wide feeds, built from approved tasks only (the same tasks the stat chips count). */
  feeds: { todaysTasks: TaskRow[]; pendingTasks: TaskRow[]; overdueTasks: TaskRow[] };
  today: string;
  filter: TeamTaskFilter;
  onFilterChange: (filter: TeamTaskFilter) => void;
  expandedUserId: string | null;
  onToggleMember: (id: string) => void;
  onEditTask: (task: TaskRow) => void;
  onNotifyManagers: () => void;
  isNotifying: boolean;
}

/** "Team Workload & Daily Tasks": who is doing what, plus today / pending / overdue feeds. */
export function AdminTeamWorkload({
  members, feeds, today, filter, onFilterChange, expandedUserId, onToggleMember, onEditTask, onNotifyManagers, isNotifying,
}: Props) {
  const feedTasks = filter === "TODAY" ? feeds.todaysTasks : filter === "OVERDUE" ? feeds.overdueTasks : feeds.pendingTasks;

  return (
    <div className="space-y-6" id="admin-team-workload-view">
      {/* Top Action Bar & Quick Metrics */}
      <div className="bg-card border rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground mr-1">Filter View:</span>
          <Button size="sm" variant={filter === "TODAY" ? "default" : "outline"} onClick={() => onFilterChange("TODAY")} className="h-8 text-xs gap-1.5">
            <Calendar className="h-3.5 w-3.5" />
            Today's Tasks ({feeds.todaysTasks.length})
          </Button>
          <Button size="sm" variant={filter === "PENDING" ? "default" : "outline"} onClick={() => onFilterChange("PENDING")} className="h-8 text-xs gap-1.5">
            <Clock className="h-3.5 w-3.5" />
            All Pending ({feeds.pendingTasks.length})
          </Button>
          <Button size="sm" variant={filter === "OVERDUE" ? "default" : "outline"} onClick={() => onFilterChange("OVERDUE")} className="h-8 text-xs gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
            Overdue ({feeds.overdueTasks.length})
          </Button>
          <Button size="sm" variant={filter === "MEMBERS" ? "default" : "outline"} onClick={() => onFilterChange("MEMBERS")} className="h-8 text-xs gap-1.5">
            <Users className="h-3.5 w-3.5" />
            Team Workload Matrix ({members.length})
          </Button>
        </div>

        {/* 1-Click Notify Managers of Today's Tasks */}
        <Button
          size="sm"
          onClick={onNotifyManagers}
          disabled={isNotifying}
          className="h-8 text-xs font-semibold bg-amber-700 hover:bg-amber-800 text-white gap-1.5 shadow-xs shrink-0"
          title="Sends an in-app briefing notification of all today's tasks and pending workloads to all managers"
        >
          <Bell className="h-3.5 w-3.5 fill-current" />
          Notify Managers of Today's Tasks
        </Button>
      </div>

      {/* Team member grid */}
      {(filter === "MEMBERS" || filter === "TODAY") && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold font-heading flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" />
              Employee Workload & Performance Breakdown
            </h3>
            <span className="text-xs text-muted-foreground">Click any employee to inspect their assigned tasks</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {members.map((member) => (
              <AdminTeamMemberCard
                key={member.user.id}
                member={member}
                today={today}
                expanded={expandedUserId === member.user.id}
                onToggle={() => onToggleMember(member.user.id)}
                onEditTask={onEditTask}
              />
            ))}
          </div>
        </div>
      )}

      {/* Today's / pending / overdue feed */}
      <div className="space-y-3 pt-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold font-heading flex items-center gap-2">
            <Calendar className="h-4 w-4 text-amber-700 dark:text-amber-400" />
            {filter === "TODAY"
              ? `Today's Daily Tasks Feed (${feeds.todaysTasks.length})`
              : filter === "OVERDUE"
              ? `Overdue Tasks (${feeds.overdueTasks.length})`
              : `All Pending Tasks Feed (${feeds.pendingTasks.length})`}
          </h3>
          <span className="text-xs text-muted-foreground">Live operational task feed across all employees</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {feedTasks.map((task) => {
            const dueToday = !isCompletedTask(task.status) && isDueToday(task.dueDate, today);
            const overdue = isOverdueTask(task, today);
            return (
              <Card
                key={task.id}
                className={cn(
                  "border bg-card p-3.5 space-y-2.5 hover:shadow-xs transition-shadow relative",
                  dueToday ? "border-l-[3px] border-l-amber-500 border-amber-300" : overdue ? "border-l-[3px] border-l-rose-500 border-rose-300" : "border-border",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 mb-1">
                      <Badge variant="outline" className="text-xs px-1.5 py-0 font-bold">{task.status}</Badge>
                      <Badge variant="secondary" className="text-xs px-1.5 py-0">{task.priority}</Badge>
                      {dueToday && (
                        <Badge className="bg-amber-500/20 text-amber-700 dark:text-amber-300 text-xs px-1.5 py-0 font-bold">Due Today</Badge>
                      )}
                      {overdue && (
                        <Badge className="bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs px-1.5 py-0 font-bold">Overdue</Badge>
                      )}
                    </div>
                    <h4 className="font-bold text-sm text-foreground leading-snug line-clamp-2">{task.title}</h4>
                  </div>

                  <Button aria-label="Edit task"
                    size="icon"
                    variant="ghost"
                    className="h-6 w-6 text-muted-foreground hover:text-foreground shrink-0"
                    onClick={() => onEditTask(task)}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </Button>
                </div>

                {task.description && (
                  <p className="text-xs text-muted-foreground line-clamp-2 bg-muted/30 p-2 rounded border border-border/20">
                    {task.description}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 text-xs border-t pt-2 text-muted-foreground">
                  <div className="flex items-center gap-1.5 truncate">
                    <User className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="font-semibold text-foreground truncate">{task.assigneeName || "Unassigned"}</span>
                  </div>
                  {task.dueDate && (
                    <div className="flex items-center gap-1 shrink-0 font-medium text-xs">
                      <Calendar className="h-3 w-3" />
                      <span>{formatTaskDay(task.dueDate)}</span>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}

          {feedTasks.length === 0 && (
            <div className="col-span-full py-12 text-center text-muted-foreground border border-dashed rounded-xl bg-muted/10">
              <CheckCircle2 className="h-8 w-8 text-emerald-700 dark:text-emerald-400 mx-auto mb-2 opacity-70" />
              <p className="font-semibold text-sm">
                {filter === "TODAY" ? "All clear! No pending tasks due today." : "No tasks matching this filter."}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
