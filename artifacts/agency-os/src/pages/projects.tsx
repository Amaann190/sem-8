import { useEffect, useState } from "react";
import { useDeepLinkId } from "@/components/projects/use-deep-link";
import {
  useCreateProject, useUpdateProject, useDeleteProject,
  useListClientOptions, getListProjectsQueryKey,
  type Project,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, FolderKanban, PlayCircle, CheckCircle2, Clock, MessageSquare } from "lucide-react";
import { SearchBar } from "@/components/common/SearchBar";
import { useConfirm } from "@/components/common/confirm-dialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/App";
import { canManageModule, isManagerOrAdminRole } from "@/lib/permissions";
import { serverMessage } from "@/lib/server-error";
import { useAssignableUsers } from "@/hooks/use-assignable-users";
import { ProjectDetailModal } from "@/components/projects/project-detail-modal";
import { ProjectCard } from "@/components/projects/project-card";
import { ProjectFormDialog } from "@/components/projects/project-form-dialog";
import {
  ProjectRequestDialog, ProjectRequestsAdminDialog, RejectAssignmentDialog,
} from "@/components/projects/project-request-dialogs";
import { useProjectRequestsAdmin } from "@/components/projects/use-project-requests";
import { STATUS_CONFIG, type ProjectPatch } from "@/components/projects/project-config";
import { isProjectOverdue } from "@/components/projects/project-logic";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { usePagedList, usePageState } from "@/hooks/use-paged-list";
import { Pagination } from "@/components/common/pagination";
import { paginate } from "@/lib/paging";

/** Earliest due date first, then earliest start, then newest created. */
function compareProjects(a: Project, b: Project): number {
  if (a.dueDate && b.dueDate) {
    const diff = new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
    if (diff !== 0) return diff;
  } else if (a.dueDate) {
    return -1;
  } else if (b.dueDate) {
    return 1;
  }
  if (a.startDate && b.startDate) {
    const diff = new Date(a.startDate).getTime() - new Date(b.startDate).getTime();
    if (diff !== 0) return diff;
  }
  const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  return bCreated - aCreated;
}

export default function ProjectsPage() {
  const { user } = useAuth();
  const isAdmin = isManagerOrAdminRole(user) || canManageModule(user, "projects");
  const qc = useQueryClient();
  const confirmAction = useConfirm();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ACTIVE");
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Project | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Project | null>(null);
  const [requestTarget, setRequestTarget] = useState<Project | null>(null);
  const [adminRequestsOpen, setAdminRequestsOpen] = useState(false);

  const requests = useProjectRequestsAdmin(isAdmin);

  // The status filter, search and stat chips are worked out in the browser, so every project is loaded (200 per request)
  // and shown 50 at a time.
  const { items: projects, isLoading, isError: projectsError, error: projectsErr, refetch: refetchProjects } = usePagedList<Project>("/api/projects", { all: true });
  const [page, setPage] = usePageState(`${search}|${statusFilter}`);
  const { data: clients } = useListClientOptions();
  const users = useAssignableUsers();

  const refresh = () => qc.invalidateQueries({ queryKey: getListProjectsQueryKey() });

  const createMutation = useCreateProject({
    mutation: {
      onSuccess: () => {
        toast.success("Project created");
        refresh();
        setFormOpen(false);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to create project")),
    },
  });

  const updateMutation = useUpdateProject({
    mutation: {
      onSuccess: () => {
        toast.success("Project updated");
        refresh();
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to update project")),
    },
  });

  const deleteMutation = useDeleteProject({
    mutation: {
      onSuccess: () => {
        toast.success("Project deleted");
        refresh();
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to delete project")),
    },
  });

  const busy = updateMutation.isPending;

  const openAdd = () => {
    setEditTarget(null);
    setFormOpen(true);
  };

  const openEdit = (p: Project) => {
    // Use the freshest copy of the project from the list cache.
    setEditTarget((projects ?? []).find((proj) => proj.id === p.id) ?? p);
    setFormOpen(true);
  };

  const submitForm = (data: ProjectPatch & { name: string }, editId: string | null) => {
    if (editId) {
      updateMutation.mutate(
        { id: editId, data },
        {
          onSuccess: () => {
            setFormOpen(false);
            setEditTarget(null);
          },
        },
      );
    } else {
      createMutation.mutate({ data });
    }
  };

  const handleQuickComplete = async (p: Project) => {
    if (busy) return;
    const ok = await confirmAction({
      title: `Mark "${p.name}" as completed?`,
      description: "The project is set to 100% and Completed. You can reopen it later by editing its status.",
      confirmLabel: "Mark Done",
      destructive: false,
    });
    if (!ok) return;
    const data: ProjectPatch = { status: "COMPLETED", completionPercentage: 100 };
    // Keep notes someone already wrote; only fill in a default when there are none.
    if (!p.completionNotes?.trim()) data.completionNotes = "Marked done by manager";
    updateMutation.mutate(
      { id: p.id, data },
      { onSuccess: () => toast.success(`Project "${p.name}" marked as Completed`) },
    );
  };

  const handleDelete = async (p: Project) => {
    if (deleteMutation.isPending) return;
    const ok = await confirmAction({
      title: `Delete project "${p.name}"?`,
      description: "This deletes the project and can affect its tasks, milestones and files.",
      confirmLabel: "Delete",
    });
    if (ok) deleteMutation.mutate({ id: p.id });
  };

  const handleAccept = (p: Project) => {
    if (busy) return;
    updateMutation.mutate({ id: p.id, data: { assignmentStatus: "ACCEPTED" } });
  };

  const handleConfirmReject = (reason: string) => {
    if (!rejectTarget || busy) return;
    updateMutation.mutate(
      { id: rejectTarget.id, data: { assignmentStatus: "REJECTED", rejectionReason: reason } },
      { onSuccess: () => setRejectTarget(null) },
    );
  };

  const list = projects ?? [];
  // A notification link (?id=) opens that project.
  const [linkedId, clearLink] = useDeepLinkId();
  useEffect(() => {
    if (!linkedId || isLoading) return;
    if (projects.some((p) => p.id === linkedId)) setDetailId(linkedId);
    else if (!projectsError) toast.error("That project is no longer available.");
    clearLink();
  }, [linkedId, isLoading, projects, projectsError, clearLink]);

  // Always the freshest copy from the list, so status changes made inside the modal show immediately.
  const detailProject = detailId ? list.find((p) => p.id === detailId) ?? null : null;
  const filtered = list
    .filter((p) => {
      if (statusFilter === "ACTIVE" && (p.status === "COMPLETED" || p.status === "CANCELLED")) return false;
      if (statusFilter !== "ALL" && statusFilter !== "ACTIVE" && p.status !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        const matchName = p.name.toLowerCase().includes(q);
        const matchClient = p.clientName?.toLowerCase().includes(q);
        const matchAssigned = p.assignedEmployeeName?.toLowerCase().includes(q);
        if (!matchName && !matchClient && !matchAssigned) return false;
      }
      return true;
    })
    .sort(compareProjects);

  const totalNotStarted = list.filter((p) => p.status === "NOT_STARTED" || p.status === "PLANNING").length;
  const totalInProgress = list.filter((p) => p.status === "IN_PROGRESS").length;
  const totalCompleted = list.filter((p) => p.status === "COMPLETED").length;
  const totalLate = list.filter((p) => isProjectOverdue(p)).length;

  const projectStatChips = [
    { label: "Not Started / Planning", value: totalNotStarted, accent: "border-l-slate-400", icon: <FolderKanban className="h-4 w-4" /> },
    { label: "In Progress", value: totalInProgress, accent: "border-l-blue-500", icon: <PlayCircle className="h-4 w-4" /> },
    { label: "Completed", value: totalCompleted, accent: "border-l-emerald-500", icon: <CheckCircle2 className="h-4 w-4" /> },
    { label: "Late / Delayed", value: totalLate, accent: "border-l-rose-500", icon: <Clock className="h-4 w-4" /> },
  ];

  return (
    <div className="p-6 space-y-6 animated-fade-in">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold font-heading">Projects</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {filtered.length} of {list.length} projects shown
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <Button
              variant="outline"
              onClick={() => { void requests.refetch(); setAdminRequestsOpen(true); }}
              className="gap-2 relative btn-micro-anim"
            >
              <MessageSquare className="h-4 w-4 text-primary" />
              Project Requests
              {requests.pendingCount > 0 && (
                <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-xs">{requests.pendingCount}</Badge>
              )}
            </Button>
          )}
          {isAdmin && (
            <Button onClick={openAdd} className="gap-2 btn-micro-anim" data-testid="add-project-btn">
              <Plus className="h-4 w-4" /> New Project
            </Button>
          )}
        </div>
      </div>

      {/* Stat chips */}
      <div className="grid grid-cols-1 sm:grid-cols-2 sm:grid-cols-4 gap-3">
        {projectStatChips.map(({ label, value, accent, icon }) => (
          <div key={label} className={cn("bg-card border border-l-[3px] rounded-xl p-4 scale-hover shadow-xs", accent)}>
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
                <p className="text-2xl font-bold font-heading mt-1">{value}</p>
              </div>
              <div className="p-2 rounded-xl bg-primary/10 text-primary shrink-0">{icon}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <SearchBar
          placeholder="Search projects or assignees…"
          value={search}
          onChange={setSearch}
          className="flex-1 min-w-48 max-w-72"
        />
        <Select value={statusFilter} onValueChange={(val) => setStatusFilter(val ?? "ACTIVE")}>
          <SelectTrigger aria-label="Status" className="w-48">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ACTIVE">Active Projects</SelectItem>
            <SelectItem value="ALL">All Statuses</SelectItem>
            {Object.entries(STATUS_CONFIG).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {projectsError && projects.length === 0 ? (
        <LoadErrorState title="Could not load projects" error={projectsErr} onRetry={() => void refetchProjects()} />
      ) : isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i}><CardContent className="p-5"><Skeleton className="h-32" /></CardContent></Card>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20">
          <div className="inline-flex p-4 rounded-2xl bg-muted/60 mb-4">
            <FolderKanban className="h-10 w-10 text-muted-foreground" />
          </div>
          <p className="font-semibold text-foreground">No projects found</p>
          <p className="text-sm text-muted-foreground mt-1">
            {search || statusFilter !== "ACTIVE"
              ? "Try adjusting your search or status filter"
              : "All active projects are complete — switch to \"All Statuses\" to see archived ones"}
          </p>
          {!search && statusFilter === "ACTIVE" && isAdmin && (
            <Button onClick={openAdd} className="mt-4 gap-2 btn-micro-anim" size="sm">
              <Plus className="h-4 w-4" /> New Project
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {paginate(filtered, page).map((p) => (
            <ProjectCard
              key={p.id}
              project={p}
              users={users ?? []}
              isAdmin={isAdmin}
              currentUserId={user?.id}
              busy={busy}
              onEdit={openEdit}
              onDelete={handleDelete}
              onAccept={handleAccept}
              onReject={setRejectTarget}
              onRequest={setRequestTarget}
              onMarkDone={handleQuickComplete}
              onMonitor={(p) => setDetailId(p.id)}
            />
          ))}
        </div>
      )}
      <Pagination page={page} total={filtered.length} onPageChange={setPage} noun="projects" />

      <ProjectFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        project={editTarget}
        clients={clients ?? []}
        users={users ?? []}
        saving={createMutation.isPending || updateMutation.isPending}
        onSubmit={submitForm}
      />

      <RejectAssignmentDialog
        open={Boolean(rejectTarget)}
        onOpenChange={(open) => { if (!open) setRejectTarget(null); }}
        busy={busy}
        onConfirm={handleConfirmReject}
      />

      <ProjectRequestDialog
        open={Boolean(requestTarget)}
        onOpenChange={(open) => { if (!open) setRequestTarget(null); }}
        project={requestTarget}
      />

      <ProjectRequestsAdminDialog
        open={adminRequestsOpen}
        onOpenChange={setAdminRequestsOpen}
        requests={requests.requests}
        loading={requests.isLoading}
        canReview={isAdmin}
        busy={requests.updating}
        onReview={requests.updateStatus}
      />

      {/* Project Detail & Monitoring Modal */}
      <ProjectDetailModal
        key={detailProject?.id ?? "none"}
        project={detailProject}
        open={!!detailProject}
        onOpenChange={(open) => !open && setDetailId(null)}
        isAdmin={isAdmin}
      />
    </div>
  );
}
