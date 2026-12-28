import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { RevisionRemarksDialog } from "@/components/dashboard/revision-remarks-dialog";
import { useDeepLinkId } from "@/components/projects/use-deep-link";
import {
  getListUsersQueryKey, useListProjects, useListUsers,
} from "@workspace/api-client-react";
import { useAuth } from "@/App";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SearchBar } from "@/components/common/SearchBar";
import { MediaLightbox } from "@/components/ui/media-lightbox";
import { canManageModule, isManagerOrAdminRole } from "@/lib/permissions";
import { todayIST } from "@/lib/ist";
import { cn } from "@/lib/utils";
import { Eye, EyeOff, Plus, Users } from "lucide-react";
import { COLUMNS, isCompletedTask, sortCompletedTasks, sortTasksByDueDate } from "./task-constants";
import { TaskActionDialogs } from "./task-action-dialogs";
import { AdminTaskBoard } from "./admin/admin-task-board";
import { AdminApprovalQueue } from "./admin/admin-approval-queue";
import { AdminTeamWorkload } from "./admin/admin-team-workload";
import { AdminRequestsTracker } from "./admin/admin-requests-tracker";
import { AdminStatChips } from "./admin/admin-stat-chips";
import { useAdminTaskActions } from "./admin/use-admin-task-actions";
import { TaskLoadError } from "./task-shared-ui";
import { usePagedList } from "@/hooks/use-paged-list";
import { taskErrorMessage, useTaskMutations } from "./use-task-data";
import {
  approvedTasks, buildDailyFeeds, buildTeamWorkload, countTasks, isPendingApproval, matchesTaskFilters,
} from "./task-filters";
import type { AdminViewTab, LightboxState, ProjectOption, TaskRow, TaskUser, TeamTaskFilter } from "./task-types";

const TAB_BUTTON = "text-xs font-semibold px-3 py-1.5 h-auto rounded-md";

export function AdminTasksView() {
  const { user } = useAuth();
  const isManager = isManagerOrAdminRole(user);
  const { refresh } = useTaskMutations();

  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [hideCompleted, setHideCompleted] = useState(false);
  const [viewTab, setViewTab] = useState<AdminViewTab>("board");
  const [teamTaskFilter, setTeamTaskFilter] = useState<TeamTaskFilter>("TODAY");
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<LightboxState>({ open: false, items: [] });

  // Dialog state. `selectedTaskState` is the task as it was when a dialog opened (the "what changed" baseline);
  // `selectedTask` is the live copy from the task list, so the dialogs show new attachments after an upload.
  const [dialogOpen, setDialogOpen] = useState(false);
  const [defaultStatus, setDefaultStatus] = useState("TODO");
  const [selectedTaskState, setSelectedTaskState] = useState<TaskRow | null>(null);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectionReasonText, setRejectionReasonText] = useState("");
  const [modifyDialogOpen, setModifyDialogOpen] = useState(false);
  const [revisionTask, setRevisionTask] = useState<{ id: string; title?: string | null } | null>(null);
  const [adminEditDialogOpen, setAdminEditDialogOpen] = useState(false);

  // The board, chips and workload tabs are computed in the browser, so every task is loaded (200 per request);
  // each board column shows its first 50 cards.
  const { items: data, isLoading, isError, error, refetch } = usePagedList<TaskRow>("/api/tasks", { all: true });
  const tasks = data;
  const selectedTask = selectedTaskState ? tasks.find((t) => t.id === selectedTaskState.id) ?? selectedTaskState : null;

  const { data: projectData } = useListProjects();
  const projects: ProjectOption[] = projectData ?? [];
  const { data: userData } = useListUsers({
    query: { queryKey: getListUsersQueryKey(), enabled: canManageModule(user, "team") },
  });
  // Deactivated accounts cannot be given work (and are not part of the workload matrix).
  const assignableUsers = useMemo(() => ((userData ?? []) as TaskUser[]).filter((u) => u.isActive !== false), [userData]);

  const actions = useAdminTaskActions({
    tasks,
    userId: user?.id,
    isManager,
    baseline: selectedTaskState,
    rejectionReason: rejectionReasonText,
    closeCreate: () => setDialogOpen(false),
    closeReject: () => setRejectDialogOpen(false),
    closeModify: () => setModifyDialogOpen(false),
    closeEdit: () => setAdminEditDialogOpen(false),
  });

  const today = todayIST();
  const filters = { priority: priorityFilter, query: searchQuery };

  // "Real" work only: PENDING / REJECTED requests are not counted anywhere on the board, chips or workload tabs.
  const active = approvedTasks(tasks);
  const filteredActive = active.filter((t) => matchesTaskFilters(t, filters));
  const completedCount = filteredActive.filter((t) => isCompletedTask(t.status)).length;
  const tasksForColumn = (status: string): TaskRow[] => {
    if (status === "DONE") return hideCompleted ? [] : sortCompletedTasks(filteredActive.filter((t) => isCompletedTask(t.status)));
    return sortTasksByDueDate(filteredActive.filter((t) => t.status === status));
  };

  const pendingTasks = tasks.filter(isPendingApproval);
  const filteredPending = sortTasksByDueDate(pendingTasks.filter((t) => matchesTaskFilters(t, filters)));
  const myRequests = tasks.filter((t) => t.requestedBy === user?.id);
  const filteredRequests = myRequests.filter((t) => matchesTaskFilters(t, filters));

  const counts = countTasks(active, today);
  const feeds = buildDailyFeeds(active, today);
  const members = buildTeamWorkload(assignableUsers, active, today);

  const openAdd = (status: string) => {
    setDefaultStatus(status);
    setDialogOpen(true);
  };
  const openEdit = (task: TaskRow) => {
    setSelectedTaskState(task);
    setAdminEditDialogOpen(true);
  };
  const openModify = (task: TaskRow) => {
    setSelectedTaskState(task);
    setModifyDialogOpen(true);
  };
  const openReject = (task: TaskRow) => {
    setSelectedTaskState(task);
    setRejectionReasonText("");
    setRejectDialogOpen(true);
  };

  // A notification link (?id=) opens that task; a request still waiting for approval opens its queue instead.
  const [linkedId, clearLink] = useDeepLinkId();
  useEffect(() => {
    if (!linkedId || isLoading) return;
    const task = tasks.find((t) => t.id === linkedId);
    if (task && isPendingApproval(task)) setViewTab("pending");
    else if (task) openEdit(task);
    else if (!isError) toast.error("That task is no longer available.");
    clearLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId, isLoading, tasks, isError, clearLink]);

  const lightboxTask = lightboxState.task;
  const canReview = isManager && lightboxTask?.status === "IN_REVIEW";

  return (
    <div className="p-6 animated-fade-in space-y-6" id="admin-tasks-container">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold font-heading">Task Management</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {viewTab === "board" && `${filteredActive.length} of ${active.length} active company tasks shown`}
            {viewTab === "pending" && `${filteredPending.length} of ${pendingTasks.length} pending requests shown`}
            {viewTab === "team-workload" && `Tracking ${feeds.todaysTasks.length} tasks due today and ${feeds.pendingTasks.length} pending tasks across ${members.length} team members`}
            {viewTab === "requests" && `${filteredRequests.length} of ${myRequests.length} your requests shown`}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1 bg-muted p-1 rounded-lg border">
            <Button variant={viewTab === "board" ? "secondary" : "ghost"} size="sm" onClick={() => setViewTab("board")} className={TAB_BUTTON} id="admin-tab-board">
              All Tasks
            </Button>
            <Button variant={viewTab === "pending" ? "secondary" : "ghost"} size="sm" onClick={() => setViewTab("pending")} className={cn(TAB_BUTTON, "relative")} id="admin-tab-pending">
              Approval Queue
              {pendingTasks.length > 0 && (
                <span className="ml-1.5 bg-rose-500 text-white text-xs font-bold px-1.5 py-0.5 rounded-full">{pendingTasks.length}</span>
              )}
            </Button>
            <Button variant={viewTab === "team-workload" ? "secondary" : "ghost"} size="sm" onClick={() => setViewTab("team-workload")} className={cn(TAB_BUTTON, "relative flex items-center gap-1.5")} id="admin-tab-team-workload">
              <Users className="h-3.5 w-3.5 text-primary" />
              Team Workload & Daily Tasks
              {counts.dueToday > 0 && (
                <span className="ml-1 bg-amber-700 text-white text-xs font-bold px-1.5 py-0.2 rounded-full">{counts.dueToday} today</span>
              )}
            </Button>
            <Button variant={viewTab === "requests" ? "secondary" : "ghost"} size="sm" onClick={() => setViewTab("requests")} className={TAB_BUTTON} id="admin-tab-requests">
              My Requests Tracker
            </Button>
          </div>

          <SearchBar placeholder="Search tasks…" value={searchQuery} onChange={setSearchQuery} className="max-w-xs" />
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
          <Button onClick={() => openAdd("TODO")} className="gap-2 btn-micro-anim" id="admin-create-task-btn">
            <Plus className="h-4 w-4" /> Add Task
          </Button>
        </div>
      </div>

      <AdminStatChips counts={counts} />

      {isLoading ? (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {COLUMNS.map((col) => (
            <Card key={col.key}><CardContent className="p-4"><Skeleton className="h-48" /></CardContent></Card>
          ))}
        </div>
      ) : isError ? (
        <TaskLoadError message={taskErrorMessage(error, "The task list could not be loaded.")} onRetry={() => void refetch()} />
      ) : (
        <>
          {viewTab === "board" && (
            <AdminTaskBoard
              tasksFor={tasksForColumn}
              completedCount={completedCount}
              hideCompleted={hideCompleted}
              onShowCompleted={() => setHideCompleted(false)}
              today={today}
              isManager={isManager}
              busy={actions.isUpdatePending}
              onAdd={openAdd}
              onDrop={actions.dropOnColumn}
              onMarkDone={actions.markDone}
              onEdit={openEdit}
              onDelete={(task) => void actions.deleteTask(task)}
              onApproveReview={actions.approveReview}
              onRequestRevisions={setRevisionTask}
              onOpenLightbox={setLightboxState}
            />
          )}

          {viewTab === "pending" && (
            <AdminApprovalQueue
              tasks={filteredPending}
              busy={actions.isUpdatePending}
              onModify={openModify}
              onReject={openReject}
              onApprove={actions.approveRequest}
              onDelete={(task) => void actions.deleteTask(task)}
            />
          )}

          {viewTab === "team-workload" && (
            <AdminTeamWorkload
              members={members}
              feeds={feeds}
              today={today}
              filter={teamTaskFilter}
              onFilterChange={setTeamTaskFilter}
              expandedUserId={expandedUserId}
              onToggleMember={(id) => setExpandedUserId((cur) => (cur === id ? null : id))}
              onEditTask={openEdit}
              onNotifyManagers={() => void actions.notifyManagers()}
              isNotifying={actions.isNotifying}
            />
          )}

          {viewTab === "requests" && <AdminRequestsTracker tasks={filteredRequests} onEdit={openEdit} />}
        </>
      )}

      <RevisionRemarksDialog
        task={revisionTask}
        requireReason
        onCancel={() => setRevisionTask(null)}
        onConfirm={(task, reason) => {
          actions.requestRevisions(task, reason);
          setRevisionTask(null);
        }}
      />

      <TaskActionDialogs
        projects={projects}
        users={assignableUsers}
        selectedTask={selectedTask}
        isUpdatePending={actions.isUpdatePending}
        onAttachmentsChanged={refresh}
        dialogOpen={dialogOpen}
        setDialogOpen={setDialogOpen}
        defaultStatus={defaultStatus}
        onCreateSubmit={actions.createTask}
        isCreatePending={actions.isCreatePending}
        rejectDialogOpen={rejectDialogOpen}
        setRejectDialogOpen={setRejectDialogOpen}
        rejectionReasonText={rejectionReasonText}
        setRejectionReasonText={setRejectionReasonText}
        onConfirmReject={actions.confirmReject}
        modifyDialogOpen={modifyDialogOpen}
        setModifyDialogOpen={setModifyDialogOpen}
        onConfirmModify={actions.confirmModify}
        adminEditDialogOpen={adminEditDialogOpen}
        setAdminEditDialogOpen={setAdminEditDialogOpen}
        onConfirmAdminEdit={actions.confirmEdit}
      />

      {/* Deliverable Artwork Lightbox Preview */}
      <MediaLightbox
        open={lightboxState.open}
        onOpenChange={(open) => setLightboxState((prev) => ({ ...prev, open }))}
        items={lightboxState.items}
        title={lightboxState.title}
        subtitle={lightboxState.subtitle}
        canApprove={canReview}
        onApprove={lightboxTask && canReview ? () => actions.approveReview(lightboxTask) : undefined}
        onRequestRevisions={lightboxTask && canReview ? () => {
          setLightboxState((prev) => ({ ...prev, open: false }));
          setRevisionTask(lightboxTask);
        } : undefined}
      />
    </div>
  );
}
