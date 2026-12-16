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
import { dayInputValue } from "../task-dates";
import type { ProjectOption, TaskRow } from "../task-types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: TaskRow | null;
  canViewProjects: boolean;
  projects: ProjectOption[];
  isPending: boolean;
  onSubmit: (form: FormData) => void;
}

/** Edit the employee's own pending request (title, priority, project, due date, description). */
export function EditRequestDialog({ open, onOpenChange, task, canViewProjects, projects, isPending, onSubmit }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit Task Request</DialogTitle>
        </DialogHeader>
        <form
          key={task?.id}
          onSubmit={(e) => {
            e.preventDefault();
            if (!isPending) onSubmit(new FormData(e.currentTarget));
          }}
          className="space-y-4 mt-2"
        >
          <div className="space-y-1.5">
            <Label>Task Title</Label>
            <Input aria-label="Task Title" name="title" defaultValue={task?.title || ""} required />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select name="priority" defaultValue={task?.priority || "MEDIUM"}>
                <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="LOW">Low</SelectItem>
                  <SelectItem value="MEDIUM">Medium</SelectItem>
                  <SelectItem value="HIGH">High</SelectItem>
                  <SelectItem value="URGENT">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {canViewProjects && (
              <div className="space-y-1.5">
                <Label>Project</Label>
                <Select name="projectId" defaultValue={task?.projectId || "none"}>
                  <SelectTrigger aria-label="Project"><SelectValue placeholder="Select project" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No project</SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Due Date</Label>
            <Input aria-label="Due Date" name="dueDate" type="date" defaultValue={dayInputValue(task?.dueDate)} />
          </div>
          <div className="space-y-1.5">
            <Label>Description / Motivation</Label>
            <Textarea aria-label="Description / Motivation" name="description" rows={3} defaultValue={task?.description || ""} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending} className="font-semibold">Save Changes</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
