import { History, Layers, MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectEntry, ReportAuditLog, ReportVersion } from "../report-types";

export function VersionHistoryDialog({ open, onOpenChange, versions }: { open: boolean; onOpenChange: (open: boolean) => void; versions?: ReportVersion[] }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-5 w-5 text-primary" /> Version History
          </DialogTitle>
          <DialogDescription className="text-xs">Every submission creates a snapshot version of the work report.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 max-h-[60dvh] overflow-y-auto py-2">
          {versions && versions.length > 0 ? (
            versions.map((v) => (
              <div key={v.id} className="p-3 border rounded-lg bg-card/50 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground">
                    Version #{v.versionNumber} ({v.statusAtVersion})
                  </span>
                  <span className="text-muted-foreground text-xs">{new Date(v.createdAt).toLocaleString()}</span>
                </div>
                <p className="text-xs text-muted-foreground">{v.changeSummary}</p>
                <div className="text-xs text-muted-foreground">Submitted by: {v.submittedByName}</div>
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground text-center py-4">No previous versions found.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AuditTrailDialog({ open, onOpenChange, logs }: { open: boolean; onOpenChange: (open: boolean) => void; logs?: ReportAuditLog[] }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" /> Audit Trail & Activity Log
          </DialogTitle>
          <DialogDescription className="text-xs">Track who edited, date/time, status transitions, and fields modified.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 max-h-[60dvh] overflow-y-auto py-2">
          {logs && logs.length > 0 ? (
            logs.map((log) => (
              <div key={log.id} className="p-3 border rounded-lg bg-card/40 space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground">
                    {log.actorName} ({log.actorRole}) -{" "}
                    <Badge variant="outline" className="text-xs">
                      {log.action}
                    </Badge>
                  </span>
                  <span className="text-muted-foreground text-xs">{new Date(log.createdAt).toLocaleString()}</span>
                </div>
                {log.managerComments && <p className="text-xs text-amber-700 dark:text-amber-400">Comment: {log.managerComments}</p>}
                {Array.isArray(log.fieldsChanged) && log.fieldsChanged.length > 0 && (
                  <div className="text-xs text-muted-foreground space-y-0.5 mt-1 bg-muted/40 p-2 rounded">
                    <strong>Fields Modified:</strong>
                    {log.fieldsChanged.map((fc, i) => (
                      <div key={i}>
                        • <code>{fc.field}</code> changed from &quot;{JSON.stringify(fc.oldValue)}&quot; to &quot;{JSON.stringify(fc.newValue)}&quot;
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground text-center py-4">No audit logs recorded yet.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ReopenRequestDialog({
  open,
  onOpenChange,
  reason,
  onReasonChange,
  submitting,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: string;
  onReasonChange: (value: string) => void;
  submitting: boolean;
  onSubmit: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Request Report Reopening</DialogTitle>
          <DialogDescription className="text-xs">Approved reports require manager authorization to reopen for editing.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <Label className="text-xs font-semibold">Reason for Reopening</Label>
          <Textarea aria-label="Reason for Reopening"
            value={reason}
            onChange={(e) => onReasonChange(e.target.value)}
            placeholder="Explain why adjustments or additional entries are needed..."
            className="text-xs min-h-[80px]"
          />
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={onSubmit} disabled={submitting || !reason.trim()}>
            Submit Request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RequestChangesDialog({
  open,
  onOpenChange,
  projects,
  feedback,
  onFeedbackChange,
  projectComments,
  onProjectCommentChange,
  submitting,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ProjectEntry[];
  feedback: string;
  onFeedbackChange: (value: string) => void;
  projectComments: Record<string, string>;
  onProjectCommentChange: (projectId: string, value: string) => void;
  submitting: boolean;
  onSubmit: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <MessageSquare className="h-5 w-5" /> Request Changes on Report
          </DialogTitle>
          <DialogDescription className="text-xs">Provide feedback for the employee on what needs correction before approval.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Overall Feedback / Manager Remarks</Label>
            <Textarea aria-label="Overall Feedback / Manager Remarks"
              value={feedback}
              onChange={(e) => onFeedbackChange(e.target.value)}
              placeholder="e.g. Please update completion percentage for Project Acme and clarify self assessment..."
              className="text-xs min-h-[80px]"
            />
          </div>

          {projects.length > 0 && (
            <div className="space-y-2">
              <Label className="text-xs font-semibold">Project Specific Comments (Optional)</Label>
              {projects.map((p) => (
                <div key={p.id} className="space-y-1 p-2 border rounded bg-muted/20">
                  <span className="text-xs font-medium">{p.projectName || "Unnamed Project"}</span>
                  <Input aria-label="Project Specific Comments (Optional)"
                    placeholder="Comment specifically on this project..."
                    value={projectComments[p.id] || ""}
                    onChange={(e) => onProjectCommentChange(p.id, e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={onSubmit} disabled={submitting} className="bg-amber-700 text-white hover:bg-amber-800 text-xs">
            Send Feedback & Request Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
