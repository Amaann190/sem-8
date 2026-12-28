import { useLocation } from "wouter";
import { toast } from "sonner";
import { useAuth } from "@/App";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api-fetch";
import { homePath } from "@/lib/route-registry";
import { useMeeting } from "@/hooks/use-meetings";
import { MeetingDetailsDialog } from "./meeting-details-dialog";
import { MeetingStatusBadge } from "./meeting-card";

/** Read-only view of one meeting, for invitees and shoot crew who do not have the Meetings section. */
export default function InvitedMeeting({ id }: { id: string }) {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const { data: meeting, isLoading, error } = useMeeting(id);
  const leave = () => navigate(homePath(user));
  return (
    <div className="p-6 space-y-3 max-w-xl mx-auto text-center">
      {isLoading && <p className="text-sm text-muted-foreground" role="status">Loading meeting...</p>}
      {error && (
        <div role="alert" className="space-y-3">
          <p className="text-sm font-semibold">This meeting is not available</p>
          <p className="text-xs text-muted-foreground">{errorMessage(error, "It may have been cancelled or deleted.")}</p>
          <Button size="sm" variant="outline" onClick={leave}>Return to Dashboard</Button>
        </div>
      )}
      <MeetingDetailsDialog
        meeting={meeting ?? null}
        onClose={leave}
        getStatusBadge={(status) => <MeetingStatusBadge status={status} />}
        copyMeetingLink={(link) => {
          navigator.clipboard
            .writeText(link)
            .then(() => toast.success("Meeting link copied to clipboard!"))
            .catch(() => toast.error("Could not copy the link"));
        }}
        canManageMeeting={() => false}
        openEditDialog={() => {}}
      />
    </div>
  );
}
