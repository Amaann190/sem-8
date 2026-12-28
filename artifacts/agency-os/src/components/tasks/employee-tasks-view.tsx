import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDeepLinkId } from "@/components/projects/use-deep-link";
import { TaskBrief } from "./task-brief";
import { getListProjectsQueryKey, useListProjects } from "@workspace/api-client-react";
import { usePagedList } from "@/hooks/use-paged-list";
import { useAuth } from "@/App";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SearchBar } from "@/components/common/SearchBar";
import { MediaLightbox } from "@/components/ui/media-lightbox";
import { canManageModule } from "@/lib/permissions";
import { todayIST } from "@/lib/ist";
import { CheckCircle2, CheckSquare, Eye, EyeOff, FileText, Plus } from "lucide-react";
import { isCompletedTask, sortCompletedTasks, sortTasksByDueDate } from "./task-constants";
import { formatTaskDay } from "./task-dates";
import { approvedTasks, isTaskAssignedTo, matchesTaskFilters } from "./task-filters";
import { TaskLoadError } from "./task-shared-ui";
import { taskErrorMessage, useTaskMutations } from "./use-task-data";
import { EmployeeAssignedTaskCard } from "./employee/employee-assigned-task-card";
import { EmployeeRequestCard } from "./employee/employee-request-card";
import { RequestTaskDialog } from "./employee/request-task-dialog";
import { EditRequestDialog } from "./employee/edit-request-dialog";
import { EditApprovedTaskDialog } from "./employee/edit-approved-task-dialog";
import { useEmployeeTaskActions } from "./employee/use-employee-task-actions";
import type { LightboxState, ProjectOption, TaskRow } from "./task-types";

export function EmployeeTasksView() {
  const { user } = useAuth();
  const canViewProjects = canManageModule(user, "projects");
  const { refresh } = useTaskMutations();

  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [hideCompleted, setHideCompleted] = useState(false);
  const [lightboxState, setLightboxState] = useState<LightboxState>({ open: false, items: [] });

  // `selectedTaskState` is the task as it was when a dialog opened (the "what changed" baseline);
  // `selectedTask` is the live copy from the task list, so the dialog shows new attachments after an upload.
  const [selectedTaskState, setSelectedTaskState] = useState<TaskRow | null>(null);
  const [requestDialogOpen, setRequestDialogOpen] = useState(false);
  const [editRequestOpen, setEditRequestOpen] = useState(false);
  const [editApprovedOpen, setEditApprovedOpen] = useState(false);
  // A finished or rejected task opened from a notification is shown read-only.
  const [readOnlyTask, setReadOnlyTask] = useState<TaskRow | null>(null);

  // Sections and filters are computed in the browser, so every task is loaded (200 per request).
  const { items: tasks, isLoading, isError, error, refetch } = usePagedList<TaskRow>("/api/tasks", { all: true });
  const selectedTask = selectedTaskState ? tasks.find((t) => t.id === selectedTaskState.id) ?? selectedTaskState : null;

  const { data: projectData } = useListProjects({
    query: { queryKey: getListProjectsQueryKey(), enabled: canViewProjects },
  });
  const projects: ProjectOption[] = projectData ?? [];

  const actions = useEmployeeTaskActions({
    canViewProjects,
    baseline: selectedTaskState,
    closeRequest: () => setRequestDialogOpen(false),
    closeEditRequest: () => setEditRequestOpen(false),
    closeEditApproved: () => setEditApprovedOpen(false),
  });

  const today = todayIST();
  const filters = { priority: priorityFilter, query: searchQuery };

  const assignedTasks = approvedTasks(tasks).filter((t) => isTaskAssignedTo(t, user?.id));
  const filteredAssigned = sortTasksByDueDate(
    // Completed work is rendered in its own section below.
    assignedTasks.filter((t) => !isCompletedTask(t.status) && matchesTaskFilters(t, filters, false)),
  );
  const completedAssigned = sortCompletedTasks(assignedTasks.filter((t) => isCompletedTask(t.status)));
  const filteredRequests = sortTasksByDueDate(
    tasks.filter((t) => t.requestedBy === user?.id).filter((t) => matchesTaskFilters(t, filters, false)),
  );

  const openEditApproved = (task: TaskRow) => {
    setSelectedTaskState(task);
    setEditApprovedOpen(true);
  };
  const openEditRequest = (task: TaskRow) => {
    setSelectedTaskState(task);
    setEditRequestOpen(true);
  };

  // A notification link (?id=) opens that task.
  const [linkedId, clearLink] = useDeepLinkId();
  useEffect(() => {
    if (!linkedId || isLoading) return;
    const task = tasks.find((t) => t.id === linkedId);
    if (!task) {
      if (!isError) toast.error("That task is no longer available.");
    } else if (task.approvalStatus === "PENDING" && task.requestedBy === user?.id) openEditRequest(task);
    else if (task.approvalStatus === "REJECTED" || isCompletedTask(task.status)) setReadOnlyTask(task);
    else openEditApproved(task);
    clearLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId, isLoading, tasks, isError, user?.id, clearLink]);

  return (
    <div className="p-6 animated-fade-in space-y-8" id="employee-workspace-container">
      {/* 1. HEADER SECTION */}
      <div className="flex items-center justify-between gap-3 flex-wrap border-b border-border/40 pb-5">
        <div>
          <h1 className="text-2xl font-bold font-heading text-foreground">My Tasks</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Personal task workspace for <span className="font-semibold text-primary">{user?.name}</span>
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <SearchBar placeholder="Search my tasks…" value={searchQuery} onChange={setSearchQuery} className="max-w-xs" />
          <Select value={priorityFilter} onValueChange={(val: string) => setPriorityFilter(val ?? "ALL")}>
            <SelectTrigger aria-label="Priority" className="w-32">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Priority</SelectItem>
              <SelectItem value="LOW">Low</SelectItem>
              <SelectItem value="MEDIUM">Medium</SelectItem>
              <SelectItem value="HIGH">High</SelectItem>
              <SelectItem value="URGENT">Urgent</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setHideCompleted(!hideCompleted)}
            className="gap-2 text-xs"
            title={hideCompleted ? "Show completed tasks" : "Hide completed tasks"}
          >
            {hideCompleted ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {hideCompleted ? "Show Done" : "Hide Done"}
          </Button>
          <Button onClick={() => setRequestDialogOpen(true)} className="gap-2 btn-micro-anim bg-primary hover:bg-primary/95 font-semibold" id="employee-request-task-btn">
            <Plus className="h-4 w-4" /> Request Task
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-6">
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      ) : isError ? (
        <TaskLoadError message={taskErrorMessage(error, "Your tasks could not be loaded.")} onRetry={() => void refetch()} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* 2. MY ASSIGNED TASKS (LEFT / LARGER COL) */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckSquare className="h-5 w-5 text-primary shrink-0" />
                <h2 className="text-lg font-bold font-heading text-foreground">My Assigned Tasks</h2>
              </div>
              <Badge variant="secondary" className="font-semibold text-xs px-2.5 py-0.5">
                {filteredAssigned.length} Tasks
              </Badge>
            </div>

            <div className="space-y-3" id="employee-assigned-tasks-list">
              {filteredAssigned.map((task) => (
                <EmployeeAssignedTaskCard
                  key={task.id}
                  task={task}
                  today={today}
                  busy={actions.isUpdatePending}
                  onStatusChange={actions.changeStatus}
                  onOpenEdit={openEditApproved}
                  onOpenLightbox={setLightboxState}
                />
              ))}

              {filteredAssigned.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-muted-foreground bg-muted/10 border border-dashed rounded-xl">
                  <CheckCircle2 className="h-10 w-10 mb-2 opacity-50 text-emerald-700 dark:text-emerald-400" />
                  <p className="text-sm font-bold text-foreground">All Caught Up!</p>
                  <p className="text-xs text-muted-foreground mt-0.5">No tasks assigned to you right now.</p>
                </div>
              )}
              {!hideCompleted && completedAssigned.length > 0 && (
                <div className="pt-4 mt-4 border-t border-border/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-muted-foreground flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" /> Completed Tasks
                    </h3>
                    <Badge variant="outline" className="text-xs">{completedAssigned.length}</Badge>
                  </div>
                  {completedAssigned.map((task) => (
                    <Card key={task.id} className="border border-emerald-200/70 bg-emerald-50/20 dark:border-emerald-900/40 dark:bg-emerald-950/10 opacity-75">
                      <div className="p-3 flex items-center justify-between gap-3">
                        <p className="text-sm font-medium line-through text-muted-foreground">{task.title}</p>
                        {task.dueDate && <span className="text-xs text-muted-foreground shrink-0">{formatTaskDay(task.dueDate, true)}</span>}
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 3. MY TASK REQUESTS TRACKER (RIGHT / SMALLER COL) */}
          <div className="lg:col-span-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-amber-700 dark:text-amber-400 shrink-0" />
                <h2 className="text-lg font-bold font-heading text-foreground">My Requests Tracker</h2>
              </div>
              <Badge variant="outline" className="font-semibold text-xs px-2.5 py-0.5">
                {filteredRequests.length} Requests
              </Badge>
            </div>

            <div className="space-y-3" id="employee-requests-list">
              {filteredRequests.map((task) => (
                <EmployeeRequestCard
                  key={task.id}
                  task={task}
                  busy={actions.isDeletePending}
                  onEdit={openEditRequest}
                  onDelete={(t) => void actions.deleteRequest(t)}
                />
              ))}

              {filteredRequests.length === 0 && (
                <div className="flex flex-col items-center justify-center py-10 text-muted-foreground bg-muted/5 border border-dashed rounded-xl">
                  <FileText className="h-8 w-8 mb-1.5 opacity-40 text-muted-foreground" />
                  <p className="text-xs font-semibold text-foreground">No Requests Found</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Submit a task request via the "+ Request Task" button.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <RequestTaskDialog
        open={requestDialogOpen}
        onOpenChange={setRequestDialogOpen}
        canViewProjects={canViewProjects}
        projects={projects}
        userName={user?.name}
        isPending={actions.isCreatePending}
        onSubmit={actions.submitRequest}
      />

      <EditRequestDialog
        open={editRequestOpen}
        onOpenChange={setEditRequestOpen}
        task={selectedTask}
        canViewProjects={canViewProjects}
        projects={projects}
        isPending={actions.isUpdatePending}
        onSubmit={actions.saveRequestEdit}
      />

      <EditApprovedTaskDialog
        open={editApprovedOpen}
        onOpenChange={setEditApprovedOpen}
        task={selectedTask}
        canViewProjects={canViewProjects}
        isPending={actions.isUpdatePending}
        onSubmit={actions.saveProgress}
        onAttachmentsChanged={refresh}
      />

      <Dialog open={!!readOnlyTask} onOpenChange={(open) => !open && setReadOnlyTask(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{readOnlyTask?.title}</DialogTitle>
          </DialogHeader>
          {readOnlyTask && (
            <div className="space-y-2 text-sm">
              <p className="font-semibold">
                {readOnlyTask.approvalStatus === "REJECTED" ? "Request rejected" : "Completed"}
              </p>
              {readOnlyTask.approvalStatus === "REJECTED" && readOnlyTask.rejectionReason && (
                <p className="text-xs">Reason: {readOnlyTask.rejectionReason}</p>
              )}
              {readOnlyTask.description && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{readOnlyTask.description}</p>}
              <TaskBrief task={readOnlyTask} />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Deliverable Artwork Lightbox Preview */}
      <MediaLightbox
        open={lightboxState.open}
        onOpenChange={(open) => setLightboxState((prev) => ({ ...prev, open }))}
        items={lightboxState.items}
        title={lightboxState.title}
        subtitle={lightboxState.subtitle}
      />
    </div>
  );
}
