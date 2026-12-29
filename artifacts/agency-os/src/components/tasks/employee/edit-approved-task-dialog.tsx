import { useEffect, useRef, useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { isCompletedTask } from "../task-constants";
import { dayInputValue } from "../task-dates";
import { TaskDeliverablesUploader } from "../task-deliverables-uploader";
import { TaskBrief } from "../task-brief";
import type { TaskRow } from "../task-types";
import { typedTextChanged, valuesChanged } from "@/lib/unsaved-changes";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: TaskRow | null;
  canViewProjects: boolean;
  isPending: boolean;
  onSubmit: (values: { description: string; status: string; deliverables: string }) => void;
  onAttachmentsChanged: () => void;
}

/** The employee's progress dialog for an approved task: status, deliverables link, uploads and notes. */
export function EditApprovedTaskDialog({ open, onOpenChange, task, canViewProjects, isPending, onSubmit, onAttachmentsChanged }: Props) {
  const [status, setStatus] = useState("TODO");
  const [deliverables, setDeliverables] = useState("");
  const [initial, setInitial] = useState({ status, deliverables });
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open || !task) return;
    const seed = {
      status: isCompletedTask(task.status) ? "IN_REVIEW" : task.status || "TODO",
      deliverables: task.deliverables || "",
    };
    setInitial(seed);
    setStatus(seed.status);
    setDeliverables(seed.deliverables);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task?.id]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      unsavedChanges={() => valuesChanged(initial, { status, deliverables }) || typedTextChanged(formRef.current)}
    >
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Approved Task</DialogTitle>
        </DialogHeader>
        <form
          ref={formRef}
          key={task?.id}
          onSubmit={(e) => {
            e.preventDefault();
            if (isPending) return;
            const description = String(new FormData(e.currentTarget).get("description") ?? "");
            onSubmit({ description, status, deliverables });
          }}
          className="space-y-4 mt-2"
        >
          <div className="space-y-1.5">
            <Label>Task Title (Locked)</Label>
            <Input aria-label="Task Title (Locked)" value={task?.title || ""} disabled className="bg-muted text-muted-foreground cursor-not-allowed" />
          </div>
          {task && <TaskBrief task={task} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Priority (Locked)</Label>
              <Input aria-label="Priority (Locked)" value={task?.priority || "MEDIUM"} disabled className="bg-muted text-muted-foreground cursor-not-allowed" />
            </div>
            <div className="space-y-1.5">
              <Label>Project (Locked)</Label>
              <Input aria-label="Project (Locked)"
                value={task?.projectId && !canViewProjects ? "Linked project" : task?.projectName || "No Project"}
                disabled
                className="bg-muted text-muted-foreground cursor-not-allowed"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="TODO">To Do</SelectItem>
                  <SelectItem value="IN_PROGRESS">In Progress</SelectItem>
                  <SelectItem value="BLOCKED">Blocked</SelectItem>
                  <SelectItem value="IN_REVIEW">Send for Review</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                Completed tasks require manager approval. Select "Send for Review" when finished.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Due Date (Locked)</Label>
              <Input aria-label="Due Date (Locked)" type="date" value={dayInputValue(task?.dueDate)} disabled className="bg-muted text-muted-foreground cursor-not-allowed" />
            </div>
          </div>

          {/* Work & Design Deliverables Upload Section */}
          <TaskDeliverablesUploader
            taskId={task?.id}
            initialAttachments={task?.attachments ?? undefined}
            deliverableLink={deliverables}
            onDeliverableLinkChange={setDeliverables}
            onAttachmentsChange={onAttachmentsChanged}
          />

          <div className="space-y-1.5">
            <Label>Description & Progress Notes</Label>
            <Textarea aria-label="Description & Progress Notes" name="description" rows={3} defaultValue={task?.description || ""} placeholder="Add details or progress updates..." />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending} className="font-semibold bg-primary hover:bg-primary/95 text-primary-foreground">
              Save Changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
