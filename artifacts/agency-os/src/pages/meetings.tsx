import { useState, useEffect, useMemo } from "react";
import { useAuth } from "@/App";
import { canManageModule } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { CalendarDays, Plus, Clapperboard, Search, Filter } from "lucide-react";
import { useListClients, useListProjects, useListUsers } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/common/confirm-dialog";
import { MeetingFormDialog, type MeetingSavePayload } from "@/components/meetings/meeting-form-dialog";
import { MeetingDetailsDialog } from "@/components/meetings/meeting-details-dialog";
import { MeetingCard, MeetingStatusBadge } from "@/components/meetings/meeting-card";
import {
  getMeetingDisplayTitle,
  MeetingItem,
  isShootMeeting,
  parseMeetingDescription,
} from "@/components/meetings/meeting-helpers";
import { errorMessage } from "@/lib/api-fetch";
import { useDeepLinkId } from "@/components/projects/use-deep-link";
import { useDeleteMeeting, useMeeting, useMeetingStatus, useMeetings, useSaveMeeting } from "@/hooks/use-meetings";

/** What is still ahead comes first, soonest first; everything already over follows, most recent first. */
function compareMeetings(a: MeetingItem, b: MeetingItem): number {
  const now = Date.now();
  const ahead = (m: MeetingItem) => m.status === "SCHEDULED" && new Date(m.endTime).getTime() >= now;
  if (ahead(a) !== ahead(b)) return ahead(a) ? -1 : 1;
  const diff = new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
  return ahead(a) ? diff : -diff;
}

export default function MeetingsPage() {
  const { user } = useAuth();
  const confirmAction = useConfirm();
  const { data: meetingsData, isLoading: loading, isError: loadError } = useMeetings();
  const meetings = useMemo(() => meetingsData ?? [], [meetingsData]);
  const saveMutation = useSaveMeeting();
  const deleteMutation = useDeleteMeeting();
  const statusMutation = useMeetingStatus();

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "MEETING" | "SHOOT">("ALL");

  // Modal States
  const [dialogOpen, setDialogOpen] = useState(false);
  const [scheduleType, setScheduleType] = useState<"MEETING" | "SHOOT">("MEETING");
  const [modalMode, setModalMode] = useState<"CREATE" | "EDIT">("CREATE");
  const [editingMeeting, setEditingMeeting] = useState<MeetingItem | null>(null);
  const [viewMeeting, setViewMeeting] = useState<MeetingItem | null>(null);

  const canViewClients = canManageModule(user, "clients");
  const canViewProjects = canManageModule(user, "projects");
  const canViewTeam = canManageModule(user, "team");
  const { data: clients } = useListClients(undefined, { query: { enabled: canViewClients } as never });
  const { data: projects } = useListProjects({ query: { enabled: canViewProjects } as never });
  const { data: usersList } = useListUsers({ query: { enabled: canViewTeam } as never });

  const isUserAdminOrManager = canManageModule(user, "meetings");

  const canManageMeeting = (m: MeetingItem) => {
    if (!m) return false;
    if (isUserAdminOrManager) return true;
    return !!user?.id && m.organizerId === user.id;
  };

  // Deep link ?id=xyz (a notification) opens that meeting.
  const [deepLinkId, clearDeepLink] = useDeepLinkId();
  const inList = deepLinkId ? meetings.find((m) => m.id === deepLinkId) : undefined;
  const { data: fetchedDeepLink, isError: deepLinkMissing } = useMeeting(deepLinkId && !inList && !loading ? deepLinkId : null);
  useEffect(() => {
    if (!deepLinkId) return;
    const found = inList ?? fetchedDeepLink;
    if (found) setViewMeeting(found);
    else if (deepLinkMissing) toast.error("That meeting is no longer available.");
    else return;
    clearDeepLink();
  }, [deepLinkId, inList, fetchedDeepLink, deepLinkMissing, clearDeepLink]);

  const openCreateDialog = () => {
    setScheduleType("MEETING");
    setModalMode("CREATE");
    setEditingMeeting(null);
    setDialogOpen(true);
  };

  const openCreateShootDialog = () => {
    setScheduleType("SHOOT");
    setModalMode("CREATE");
    setEditingMeeting(null);
    setDialogOpen(true);
  };

  const openEditDialog = (m: MeetingItem) => {
    setScheduleType(isShootMeeting(m) ? "SHOOT" : "MEETING");
    setModalMode("EDIT");
    setEditingMeeting(m);
    setDialogOpen(true);
  };

  const handleSaveMeeting = async (payload: MeetingSavePayload) => {
    const editing = modalMode === "EDIT" && editingMeeting ? editingMeeting : null;
    try {
      await saveMutation.mutateAsync({ id: editing?.id, payload });
      toast.success(editing ? "Meeting updated successfully" : "Meeting scheduled successfully");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to save meeting"));
      throw err;
    }
  };

  const handleDeleteMeeting = async (m: MeetingItem) => {
    const ok = await confirmAction({
      title: "Delete this meeting?",
      description: "This action cannot be undone. The meeting record will be permanently deleted from the system and attendees notified.",
      confirmLabel: "Delete Meeting",
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync(m.id);
      toast.success("Meeting deleted");
      if (viewMeeting?.id === m.id) setViewMeeting(null);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to delete meeting"));
    }
  };

  const handleStatusChange = async (m: MeetingItem, newStatus: string) => {
    if (statusMutation.isPending) return;
    try {
      await statusMutation.mutateAsync({ id: m.id, status: newStatus });
      toast.success(`Meeting status updated to ${newStatus.toLowerCase()}`);
    } catch (err) {
      toast.error(errorMessage(err, "Update failed"));
    }
  };

  const copyMeetingLink = (link: string) => {
    navigator.clipboard
      .writeText(link)
      .then(() => toast.success("Meeting link copied to clipboard!"))
      .catch(() => toast.error("Could not copy the link"));
  };

  const getStatusBadge = (status: string) => <MeetingStatusBadge status={status} />;

  const filteredMeetings = useMemo(() => {
    return meetings.filter((m) => {
      const isShoot = isShootMeeting(m);
      if (typeFilter === "MEETING" && isShoot) return false;
      if (typeFilter === "SHOOT" && !isShoot) return false;

      const title = getMeetingDisplayTitle(m.title);
      const matchesSearch =
        searchQuery.trim() === "" ||
        title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (m.location && m.location.toLowerCase().includes(searchQuery.toLowerCase())) ||
        parseMeetingDescription(m.description).description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (m.clientName && m.clientName.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (m.projectName && m.projectName.toLowerCase().includes(searchQuery.toLowerCase()));

      const matchesStatus = statusFilter === "ALL" || m.status === statusFilter;
      return matchesSearch && matchesStatus;
    }).sort(compareMeetings);
  }, [meetings, searchQuery, statusFilter, typeFilter]);

  return (
    <TooltipProvider>
      <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto animated-fade-in">
        {/* Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
              <CalendarDays className="h-6 w-6 text-primary" /> Meetings & Shoots
            </h1>
            <p className="text-xs text-muted-foreground mt-1">
              Schedule meetings, coordinate shoots with specific crew members, and manage specifications seamlessly.
            </p>
          </div>
          {isUserAdminOrManager && (
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                onClick={openCreateShootDialog}
                className="gap-2 shadow-xs shrink-0 bg-violet-600 hover:bg-violet-700 text-white font-semibold text-xs h-9"
              >
                <Clapperboard className="h-4 w-4" /> Schedule Shoot
              </Button>
              <Button onClick={openCreateDialog} variant="outline" className="gap-2 shadow-xs shrink-0 text-xs h-9">
                <Plus className="h-4 w-4" /> Schedule Meeting
              </Button>
            </div>
          )}
        </div>

        {/* Filters & Search Bar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-card p-3 rounded-xl border border-border shadow-2xs">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input aria-label="Search by title, location, client or project"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by title, location, client or project..."
              className="pl-9 text-xs"
            />
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Type Filter */}
            <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-lg text-xs">
              {[
                { id: "ALL", label: "All Types" },
                { id: "MEETING", label: "Meetings" },
                { id: "SHOOT", label: "Shoots" },
              ].map((tp) => (
                <button
                  key={tp.id}
                  onClick={() => setTypeFilter(tp.id as "ALL" | "MEETING" | "SHOOT")}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
                    typeFilter === tp.id
                      ? "bg-background text-foreground shadow-2xs font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {tp.label}
                </button>
              ))}
            </div>

            <Filter className="h-4 w-4 text-muted-foreground shrink-0 hidden sm:inline" />

            {/* Status Filter */}
            <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-lg text-xs">
              {["ALL", "SCHEDULED", "COMPLETED", "CANCELLED"].map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-medium transition-colors capitalize",
                    statusFilter === st
                      ? "bg-background text-foreground shadow-2xs font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {st.toLowerCase()}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Meetings Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-56 w-full rounded-xl" />
            ))}
          </div>
        ) : loadError && meetings.length === 0 ? (
          <Card className="p-12 text-center border border-dashed">
            <h3 className="text-base font-semibold text-destructive">Could not load meetings</h3>
            <p className="text-xs mt-1 text-muted-foreground">Check your connection and try again; the list refreshes automatically.</p>
          </Card>
        ) : filteredMeetings.length === 0 ? (
          <Card className="p-12 text-center text-muted-foreground border border-dashed">
            <CalendarDays className="h-12 w-12 mx-auto mb-3 opacity-30 text-primary" />
            <h3 className="text-base font-semibold text-foreground">No meetings found</h3>
            <p className="text-xs mt-1">
              {searchQuery || statusFilter !== "ALL"
                ? "Try adjusting your search query or status filters."
                : 'Click "Schedule Meeting" above to set up a new meeting with your team or client.'}
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredMeetings.map((m) => (
              <MeetingCard
                key={m.id}
                m={m}
                canManage={canManageMeeting(m)}
                statusPending={statusMutation.isPending}
                onView={setViewMeeting}
                onEdit={openEditDialog}
                onDelete={handleDeleteMeeting}
                onStatus={handleStatusChange}
                onCopyLink={copyMeetingLink}
              />
            ))}
          </div>
        )}

        {/* View Meeting Details Dialog */}
        <MeetingDetailsDialog
          meeting={viewMeeting}
          onClose={() => setViewMeeting(null)}
          getStatusBadge={getStatusBadge}
          copyMeetingLink={copyMeetingLink}
          canManageMeeting={canManageMeeting}
          openEditDialog={openEditDialog}
        />

        {/* Schedule / Edit Meeting Dialog */}
        <MeetingFormDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          modalMode={modalMode}
          meetingToEdit={editingMeeting}
          initialMeetingType={scheduleType}
          clients={clients}
          projects={projects}
          usersList={usersList}
          canViewClients={canViewClients}
          canViewProjects={canViewProjects}
          canViewTeam={canViewTeam}
          onSave={handleSaveMeeting}
        />
      </div>
    </TooltipProvider>
  );
}
