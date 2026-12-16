import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ReviewTask } from "./dashboard-types";

/** Asks the reviewer why a task is going back to In Progress; the reason is sent to the assignee. */
export function RevisionRemarksDialog({
  task,
  requireReason = false,
  onCancel,
  onConfirm,
}: {
  task: ReviewTask | null;
  /** When true the reviewer must type a reason before sending the task back. */
  requireReason?: boolean;
  onCancel: () => void;
  onConfirm: (task: ReviewTask, reason: string | undefined) => void;
}) {
  const [remarks, setRemarks] = useState("");

  useEffect(() => {
    setRemarks("");
  }, [task?.id]);

  const trimmed = remarks.trim();
  const blocked = requireReason && !trimmed;

  return (
    <Dialog open={!!task} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-foreground flex items-center gap-2">
            <Undo2 className="h-4 w-4 text-amber-700 dark:text-amber-400" />
            Request Revisions on Task
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3.5 pt-2">
          <div>
            <p className="text-xs text-muted-foreground">
              Task: <strong className="text-foreground">{task?.title}</strong>
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Assignee: <strong className="text-primary">{task?.assigneeName || "Team Member"}</strong>
            </p>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Feedback / Rejection Remarks{requireReason ? " (required):" : " (Optional):"}</Label>
            <Textarea aria-label="Feedback / Rejection Remarks"
              rows={3}
              placeholder="e.g. Please change logo position, adjust brand color, and export in 1080x1080 resolution…"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="text-xs"
            />
            <p className="text-xs text-muted-foreground">
              The task will be moved back to <strong>In Progress</strong> and the assignee will be notified of your remarks.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" size="sm" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={blocked}
              onClick={() => task && onConfirm(task, trimmed || undefined)}
              className="font-semibold"
            >
              Send Rejection & Request Changes
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
