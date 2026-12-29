import { useEffect } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import type { TaskInput } from "@workspace/api-client-react";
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
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { normalizeCreateInput } from "../task-form-payload";
import { useSubprojects } from "../use-task-data";
import type { ProjectOption } from "../task-types";

interface RequestFormValues {
  title: string;
  priority: string;
  projectId: string;
  subprojectId: string;
  dueDate: string;
  description: string;
}

const BLANK: RequestFormValues = { title: "", priority: "MEDIUM", projectId: "", subprojectId: "", dueDate: "", description: "" };

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canViewProjects: boolean;
  projects: ProjectOption[];
  userName?: string;
  isPending: boolean;
  onSubmit: (input: TaskInput) => void;
}

/** The employee's "Request Task" dialog. The task is requested for themselves and waits for approval. */
export function RequestTaskDialog({ open, onOpenChange, canViewProjects, projects, userName, isPending, onSubmit }: Props) {
  const { register, handleSubmit, control, reset, setValue, formState: { isDirty } } = useForm<RequestFormValues>({ defaultValues: BLANK });
  const watchProjectId = useWatch({ control, name: "projectId" });
  const { data: subprojects = [] } = useSubprojects(watchProjectId, open && canViewProjects);

  useEffect(() => {
    if (open) reset(BLANK);
  }, [open, reset]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={isDirty}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request Task</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit((data) => onSubmit(normalizeCreateInput({ ...data })))} className="space-y-4 mt-2">
          <WriteWithAI
            context="task"
            onFill={(fields) => {
              if (fields.title) setValue("title", String(fields.title), { shouldDirty: true });
              if (fields.description) setValue("description", String(fields.description), { shouldDirty: true });
              if (fields.priority) setValue("priority", String(fields.priority), { shouldDirty: true });
              if (fields.dueDate) setValue("dueDate", String(fields.dueDate), { shouldDirty: true });
            }}
          />
          <div className="space-y-1.5">
            <Label>Task Title</Label>
            <Input aria-label="Task Title" {...register("title", { required: "Required" })} placeholder="What task needs to be completed?" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Controller control={control} name="priority" render={({ field }) => (
                <Select value={field.value ?? "MEDIUM"} onValueChange={field.onChange}>
                  <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LOW">Low</SelectItem>
                    <SelectItem value="MEDIUM">Medium</SelectItem>
                    <SelectItem value="HIGH">High</SelectItem>
                    <SelectItem value="URGENT">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              )} />
            </div>
          </div>

          {canViewProjects && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Project</Label>
                <Controller control={control} name="projectId" render={({ field }) => (
                  <Select
                    value={field.value || "none"}
                    onValueChange={(val: string) => {
                      field.onChange(val === "none" ? "" : val);
                      setValue("subprojectId", "");
                    }}
                  >
                    <SelectTrigger aria-label="Project"><SelectValue placeholder="Select project" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No project</SelectItem>
                      {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )} />
              </div>

              <div className="space-y-1.5">
                <Label>Subproject (Module)</Label>
                <Controller control={control} name="subprojectId" render={({ field }) => (
                  <Select
                    value={field.value || "none"}
                    onValueChange={(val: string) => field.onChange(val === "none" ? "" : val)}
                    disabled={!watchProjectId}
                  >
                    <SelectTrigger aria-label="Subproject (Module)">
                      <SelectValue placeholder={watchProjectId ? "Select subproject" : "Select project first"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">General / No Subproject</SelectItem>
                      {subprojects.map((sp) => <SelectItem key={sp.id} value={sp.id}>↳ {sp.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )} />
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Assignee</Label>
              <div className="h-10 px-3 py-2 rounded-md border border-input bg-muted/50 text-sm flex items-center select-none text-muted-foreground font-medium">
                {userName || "Assign to myself"}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Due Date</Label>
              <Input aria-label="Due Date" {...register("dueDate")} type="date" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Description / Motivation</Label>
            <Textarea aria-label="Description / Motivation" {...register("description")} rows={3} placeholder="Provide details or motivation for this task request..." />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={isPending} className="font-semibold bg-primary hover:bg-primary/95 text-primary-foreground">
              Submit Request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
