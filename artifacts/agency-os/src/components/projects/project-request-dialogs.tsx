import { useEffect, useState } from "react";
import { MessageSquare, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePromptText } from "@/components/common/confirm-dialog";
import { cn } from "@/lib/utils";
import { useSubmitProjectRequest, type ProjectRequest } from "./use-project-requests";

/** Employee: ask for resources, an extension or a change on one project. */
export function ProjectRequestDialog({
  open,
  onOpenChange,
  project,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: { id: string; name: string } | null;
}) {
  const [requestType, setRequestType] = useState("RESOURCE_NEEDED");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const { submit, pending } = useSubmitProjectRequest(() => onOpenChange(false));

  useEffect(() => {
    if (open) {
      setRequestType("RESOURCE_NEEDED");
      setTitle("");
      setDescription("");
    }
  }, [open, project?.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-primary" /> Request Resource or Modification
          </DialogTitle>
          <DialogDescription>
            Submit a request for "{project?.name}". Nothing changes immediately until an administrator approves your request.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label>Request Type</Label>
            <Select value={requestType} onValueChange={(v) => setRequestType(v ?? "RESOURCE_NEEDED")}>
              <SelectTrigger aria-label="Request Type">
                <SelectValue placeholder="Select type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="RESOURCE_NEEDED">Need Additional Resources (e.g. Designer, QA, Backend)</SelectItem>
                <SelectItem value="EXTENSION_NEEDED">Need Deadline Extension</SelectItem>
                <SelectItem value="CLARIFICATION_NEEDED">Need Scope / Client Clarification</SelectItem>
                <SelectItem value="MODIFICATION_REQUESTED">Request Project Modification</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Subject / Title (Optional)</Label>
            <Input aria-label="Subject / Title (Optional)" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Need one more designer for UI components" />
          </div>

          <div className="space-y-1.5">
            <Label>Details / Justification <span className="text-rose-600 dark:text-rose-400">*</span></Label>
            <Textarea aria-label="Details / Justification"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Explain what resources or changes are required and why..."
              rows={4}
              aria-invalid={!description.trim()}
            />
          </div>
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => project && submit(project.id, { requestType, title, description })}
            disabled={pending || !project || !description.trim()}
          >
            {pending ? "Submitting..." : "Submit Request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Admin: review everything employees asked for. */
export function ProjectRequestsAdminDialog({
  open,
  onOpenChange,
  requests,
  loading,
  canReview,
  busy,
  onReview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  requests: ProjectRequest[];
  loading: boolean;
  canReview: boolean;
  busy: boolean;
  onReview: (id: string, status: "APPROVED" | "REJECTED", note?: string) => void;
}) {
  const promptText = usePromptText();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-primary" /> Project Requests Manager
          </DialogTitle>
          <DialogDescription>Review resource and project modification requests submitted by team members.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 mt-3">
          {loading ? (
            <div className="p-8 text-center text-muted-foreground text-sm">Loading project requests...</div>
          ) : requests.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground text-sm border border-dashed rounded-xl">No project requests found.</div>
          ) : (
            <div className="space-y-3">
              {requests.map((req) => (
                <div key={req.id} className="p-4 rounded-xl border bg-card space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-foreground">{req.title || req.requestType}</span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-xs",
                            req.status === "PENDING"
                              ? "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30"
                              : req.status === "APPROVED"
                              ? "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
                              : "bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
                          )}
                        >
                          {req.status}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        Project: <strong className="text-foreground">{req.projectName}</strong> | Submitted by: <strong className="text-foreground">{req.requesterName}</strong>
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {req.createdAt ? new Date(req.createdAt).toLocaleDateString() : ""}
                    </span>
                  </div>

                  <p className="text-xs text-foreground bg-muted/40 p-2.5 rounded-lg border border-border/40 whitespace-pre-wrap">{req.description}</p>

                  {req.adminNotes && (
                    <div className="text-xs text-muted-foreground bg-blue-50/50 dark:bg-blue-950/20 p-2 rounded-md border border-blue-200/50">
                      <strong>Admin Note:</strong> {req.adminNotes}
                    </div>
                  )}

                  {canReview && req.status === "PENDING" && (
                    <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/40">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs border-rose-300 text-rose-700 hover:bg-rose-100"
                        disabled={busy}
                        onClick={async () => {
                          const note = await promptText({ title: "Reject this request?", inputLabel: "Admin note (optional)", confirmLabel: "Reject Request" });
                          if (note === null) return;
                          onReview(req.id, "REJECTED", note.trim() || undefined);
                        }}
                      >
                        Reject Request
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 text-xs bg-emerald-700 hover:bg-emerald-800 text-white"
                        disabled={busy}
                        onClick={async () => {
                          const note = await promptText({ title: "Approve this request?", inputLabel: "Admin note (optional)", confirmLabel: "Approve Request", destructive: false });
                          if (note === null) return;
                          onReview(req.id, "APPROVED", note.trim() || undefined);
                        }}
                      >
                        Approve Request
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The project assignee must give a reason when declining an assignment. */
export function RejectAssignmentDialog({
  open,
  onOpenChange,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
            <AlertCircle className="h-5 w-5" /> Reject Project Assignment
          </DialogTitle>
          <DialogDescription>
            Please provide a clear reason for rejecting this project assignment. The project creator and administrators will be notified.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 mt-2">
          <Label className="font-semibold">Rejection Reason <span className="text-rose-600 dark:text-rose-400">*</span></Label>
          <Textarea aria-label="Rejection Reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain why you are unable to take on this project assignment..."
            rows={4}
            aria-invalid={!reason.trim()}
            className="border-rose-200 focus:border-rose-400 focus:ring-rose-400"
          />
        </div>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" onClick={() => onConfirm(reason.trim())} disabled={busy || !reason.trim()}>
            Confirm Rejection
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
