import { useEffect, useRef, useState } from "react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { dayInputValue } from "../task-dates";
import type { ProjectOption, TaskRow } from "../task-types";
import { typedTextChanged } from "@/lib/unsaved-changes";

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
  const formRef = useRef<HTMLFormElement>(null);
  const initialPriority = task?.priority || "MEDIUM";
  const initialProject = task?.projectId || "none";
  // Only used to know whether something was changed; the form itself is read from its fields.
  const [picked, setPicked] = useState<{ priority?: string; projectId?: string }>({});
  useEffect(() => {
    if (open) setPicked({});
  }, [open, task?.id]);

  const hasChanges = () =>
    (picked.priority ?? initialPriority) !== initialPriority ||
    (picked.projectId ?? initialProject) !== initialProject ||
    typedTextChanged(formRef.current);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={hasChanges}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit Task Request</DialogTitle>
        </DialogHeader>
        <form
          ref={formRef}
          key={task?.id}
          onSubmit={(e) => {
            e.preventDefault();
            if (!isPending) onSubmit(new FormData(e.currentTarget));
          }}
          className="space-y-4 mt-2"
        >
          <Field label="Task Title">
            <Input name="title" defaultValue={task?.title || ""} required />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Priority">
              <Select name="priority" defaultValue={initialPriority} onValueChange={(priority: string) => setPicked((p) => ({ ...p, priority }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="LOW">Low</SelectItem>
                  <SelectItem value="MEDIUM">Medium</SelectItem>
                  <SelectItem value="HIGH">High</SelectItem>
                  <SelectItem value="URGENT">Urgent</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {canViewProjects && (
              <Field label="Project">
                <Select name="projectId" defaultValue={initialProject} onValueChange={(projectId: string) => setPicked((p) => ({ ...p, projectId }))}>
                  <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No project</SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            )}
          </div>
          <Field label="Due Date">
            <Input name="dueDate" type="date" defaultValue={dayInputValue(task?.dueDate)} />
          </Field>
          <Field label="Description / Motivation">
            <Textarea name="description" rows={3} defaultValue={task?.description || ""} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending} className="font-semibold">Save Changes</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
