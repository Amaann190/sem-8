import type { Project, AssignableUser as TeamUser } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from "@/components/ui/tooltip";
import {
  Trash2, Pencil, Calendar, CheckCircle2, User, AlertCircle, Check, X, MessageSquare, Activity,
} from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { ProjectSubprojects } from "@/components/projects/subprojects-manager";
import { ASSIGNMENT_STATUS_CONFIG, PRIORITY_CONFIG, STATUS_BORDER, STATUS_CONFIG } from "./project-config";
import { isProjectOverdue, projectProgress } from "./project-logic";

export interface ProjectCardProps {
  project: Project;
  users: TeamUser[];
  isAdmin: boolean;
  currentUserId?: string;
  /** True while a project update is in flight: all action buttons are disabled. */
  busy: boolean;
  onEdit: (p: Project) => void;
  onDelete: (p: Project) => void;
  onAccept: (p: Project) => void;
  onReject: (p: Project) => void;
  onRequest: (p: Project) => void;
  onMarkDone: (p: Project) => void;
  onMonitor: (p: Project) => void;
}

export function ProjectCard({
  project: p, users, isAdmin, currentUserId, busy,
  onEdit, onDelete, onAccept, onReject, onRequest, onMarkDone, onMonitor,
}: ProjectCardProps) {
  const sc = STATUS_CONFIG[p.status ?? "NOT_STARTED"] ?? STATUS_CONFIG.NOT_STARTED;
  const pc = PRIORITY_CONFIG[p.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
  const borderAccent = STATUS_BORDER[p.status ?? "NOT_STARTED"] ?? "border-l-slate-400";
  const isOverdue = isProjectOverdue(p);
  const progress = projectProgress(p);

  const isAssignedToMe = p.assignedTo === currentUserId;
  const isPendingForMe = isAssignedToMe && p.assignmentStatus === "PENDING";
  const assignStatusInfo = p.assignmentStatus ? ASSIGNMENT_STATUS_CONFIG[p.assignmentStatus.toUpperCase()] : null;
  const AssignIcon = assignStatusInfo?.icon;
  const coAssignees = Array.isArray(p.coAssignees) ? p.coAssignees : [];

  return (
    <Card className={cn("scale-hover border-l-[3px] group flex flex-col justify-between", borderAccent)}>
      <CardContent className="p-5 space-y-3 flex-1 flex flex-col justify-between">
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold line-clamp-2 text-sm">{p.name}</p>
              {p.clientName && <p className="text-xs text-muted-foreground mt-0.5 truncate">{p.clientName}</p>}
            </div>
            <div className="flex gap-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
              {isAdmin && (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        aria-label={`Edit ${p.name}`}
                        onClick={(e) => { e.stopPropagation(); onEdit(p); }}
                        data-testid={`edit-project-${p.id}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent className="z-50 bg-slate-900 border border-slate-800 text-slate-100 dark:bg-slate-950 dark:border-slate-850 p-3 max-w-sm whitespace-pre-wrap rounded-lg shadow-xl leading-relaxed text-xs font-normal pointer-events-none">
                      {p.description && p.description.trim() ? p.description : "No description available."}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
              {isAdmin && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-destructive hover:text-destructive"
                  aria-label={`Delete ${p.name}`}
                  onClick={() => onDelete(p)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 items-center">
            <Badge variant="outline" className={sc.className + " text-xs border"}>{sc.label}</Badge>
            <Badge variant="outline" className={pc.className + " text-xs"}>{pc.label}</Badge>
            {assignStatusInfo && (
              <Badge variant="outline" className={cn("text-xs border gap-1 items-center font-medium", assignStatusInfo.className)}>
                {AssignIcon && <AssignIcon className="h-3 w-3" />}
                {assignStatusInfo.label}
              </Badge>
            )}
          </div>

          {/* Assignment details section */}
          {(p.assignedEmployeeName || p.assignedTo || coAssignees.length > 0) && (
            <div className="p-2.5 rounded-lg bg-muted/40 border border-border/50 text-xs space-y-1.5">
              {(p.assignedEmployeeName || p.assignedTo) && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground flex items-center gap-1 font-medium">
                    <User className="h-3.5 w-3.5 text-primary shrink-0" />
                    Assigned To:
                  </span>
                  <span className="font-semibold text-foreground truncate">{p.assignedEmployeeName || "Employee"}</span>
                </div>
              )}

              {coAssignees.length > 0 && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-muted-foreground flex items-center gap-1 font-medium shrink-0">
                    <User className="h-3.5 w-3.5 text-primary shrink-0" />
                    Also:
                  </span>
                  <span className="flex flex-wrap gap-1 justify-end">
                    {coAssignees.map((id) => {
                      const u = users.find((usr) => usr.id === id);
                      return u ? (
                        <span key={id} className="inline-flex items-center bg-primary/10 text-primary px-1.5 py-0.5 rounded-full text-xs font-medium">
                          {u.name.split(" ")[0]}
                        </span>
                      ) : null;
                    })}
                  </span>
                </div>
              )}

              {p.assignmentDescription && (
                <div className="pt-1 border-t border-border/40 text-muted-foreground leading-relaxed">
                  <span className="font-medium text-foreground">Note: </span>
                  {p.assignmentDescription}
                </div>
              )}

              {p.assignmentStatus === "REJECTED" && p.rejectionReason && (
                <div className="pt-1.5 border-t border-rose-200/60 dark:border-rose-900/40 text-rose-700 dark:text-rose-400 flex items-start gap-1.5 font-medium">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <div>
                    <span>Rejection Reason: </span>
                    <span className="font-normal italic text-rose-700 dark:text-rose-300">{p.rejectionReason}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {(p.startDate || p.dueDate) && (
            <div className={cn(
              "flex items-center gap-1.5 text-xs pt-2 border-t border-border/50",
              isOverdue ? "text-rose-600 dark:text-rose-400 font-medium" : "text-muted-foreground",
            )}>
              <Calendar className="h-3 w-3 shrink-0" />
              {p.startDate && <span>{formatDateOnly(p.startDate, "dd MMM")}</span>}
              {p.startDate && p.dueDate && <span>—</span>}
              {p.dueDate && <span>{formatDateOnly(p.dueDate, "dd MMM yyyy")}</span>}
              {isOverdue && <span className="ml-auto bg-destructive/10 text-destructive dark:bg-destructive/20 px-1.5 py-0.5 rounded text-xs font-semibold">Overdue</span>}
            </div>
          )}
        </div>

        {/* Accept / Reject actions for assigned employee */}
        {isPendingForMe && (
          <div className="mt-3 pt-3 border-t border-amber-200/60 dark:border-amber-900/40 bg-amber-50/50 dark:bg-amber-950/20 p-2.5 rounded-lg flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-amber-800 dark:text-amber-300">Assignment Pending Action</span>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-900/50 gap-1 font-semibold"
                onClick={() => onAccept(p)}
                disabled={busy}
              >
                <Check className="h-3.5 w-3.5" /> Accept
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-rose-300 text-rose-700 hover:bg-rose-100 hover:text-rose-800 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-900/50 gap-1 font-semibold"
                onClick={() => onReject(p)}
                disabled={busy}
              >
                <X className="h-3.5 w-3.5" /> Reject
              </Button>
            </div>
          </div>
        )}

        {/* Subprojects Section */}
        <ProjectSubprojects projectId={p.id} isAdmin={isAdmin} />

        {/* Progress */}
        <div className="mt-3 pt-2 border-t border-border/50 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span className="text-muted-foreground uppercase">Progress</span>
            <span className="text-primary">{progress}%</span>
          </div>
          <div className="w-full bg-muted h-1.5 rounded-full overflow-hidden">
            <div
              style={{ width: `${progress}%` }}
              className={cn("h-full rounded-full transition-all duration-300", progress === 100 || p.status === "COMPLETED" ? "bg-emerald-500" : "bg-primary")}
            />
          </div>
        </div>

        {/* Request Resources, Mark Done & View Monitoring Actions */}
        <div className="mt-3 pt-2 border-t border-border/50 flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="text-xs gap-1 text-muted-foreground hover:text-foreground h-7 px-2"
              onClick={(e) => { e.stopPropagation(); onRequest(p); }}
            >
              <MessageSquare className="h-3.5 w-3.5" /> Request
            </Button>

            {isAdmin && (
              p.status !== "COMPLETED" ? (
                <Button
                  size="sm"
                  className="text-xs gap-1 font-bold h-7 px-2 bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs"
                  onClick={(e) => { e.stopPropagation(); onMarkDone(p); }}
                  disabled={busy}
                  title="Mark project as Completed"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Mark Done
                </Button>
              ) : (
                <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 gap-1 text-xs font-bold h-6 px-2">
                  <CheckCircle2 className="h-3 w-3" /> Done
                </Badge>
              )
            )}
          </div>

          <Button
            size="sm"
            variant="outline"
            className="text-xs gap-1.5 font-bold h-7 border-primary/30 text-primary hover:bg-primary/10"
            onClick={(e) => { e.stopPropagation(); onMonitor(p); }}
          >
            <Activity className="h-3.5 w-3.5" /> Monitor & Details
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
