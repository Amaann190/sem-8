import { useEffect, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Plus } from "lucide-react";
import type { TaskInput } from "@workspace/api-client-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Field } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { MultiAssigneePicker } from "@/components/common/MultiAssigneePicker";
import { COLUMNS } from "../task-constants";
import { normalizeCreateInput } from "../task-form-payload";
import { useSubprojects } from "../use-task-data";
import type { ProjectOption, TaskUser } from "../task-types";
import { QuickAddSubprojectDialog } from "./quick-add-subproject-dialog";

interface CreateFormValues {
  title: string;
  status: string;
  priority: string;
  projectId: string;
  subprojectId: string;
  assigneeId: string;
  startDate: string;
  dueDate: string;
  description: string;
  objective: string;
  requirements: string;
  deliverables: string;
  notes: string;
  assignmentNote: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultStatus: string;
  projects: ProjectOption[];
  users: TaskUser[];
  onSubmit: (data: TaskInput) => void;
  isPending: boolean;
}

function blankValues(status: string): CreateFormValues {
  return {
    title: "", status, priority: "MEDIUM", projectId: "", subprojectId: "", assigneeId: "",
    startDate: "", dueDate: "", description: "", objective: "", requirements: "",
    deliverables: "", notes: "", assignmentNote: "",
  };
}

export function CreateTaskDialog({ open, onOpenChange, defaultStatus, projects, users, onSubmit, isPending }: Props) {
  const { register, handleSubmit, control, setValue, reset, formState: { isDirty, errors } } = useForm<CreateFormValues>({
    defaultValues: blankValues(defaultStatus),
  });
  const watchProjectId = useWatch({ control, name: "projectId" });
  const [coAssignees, setCoAssignees] = useState<string[]>([]);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const { data: subprojects = [] } = useSubprojects(watchProjectId, open);

  useEffect(() => {
    if (open) {
      reset(blankValues(defaultStatus));
      setCoAssignees([]);
    }
  }, [open, defaultStatus, reset]);

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => { onOpenChange(next); if (!next) setCoAssignees([]); }}
        unsavedChanges={isDirty || coAssignees.length > 0}
      >
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Task</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={handleSubmit((data) => onSubmit(normalizeCreateInput({ ...data }, coAssignees)))}
            className="space-y-4 mt-2"
          >
            <WriteWithAI
              context="task"
              onFill={(fields) => {
                if (fields.title) setValue("title", String(fields.title), { shouldDirty: true });
                if (fields.description) setValue("description", String(fields.description), { shouldDirty: true });
                if (fields.priority) setValue("priority", String(fields.priority), { shouldDirty: true });
                if (fields.dueDate) setValue("dueDate", String(fields.dueDate), { shouldDirty: true });
              }}
            />
            <Field label="Title" error={errors.title?.message} required>
              <Input {...register("title", { required: "Required", validate: (v) => v.trim().length > 0 || "Required" })} placeholder="Task title" />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Status">
                <Controller control={control} name="status" render={({ field }) => (
                  <Select value={field.value ?? defaultStatus} onValueChange={field.onChange}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {COLUMNS.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )} />
              </Field>
              <Field label="Priority">
                <Controller control={control} name="priority" render={({ field }) => (
                  <Select value={field.value ?? "MEDIUM"} onValueChange={field.onChange}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="LOW">Low</SelectItem>
                      <SelectItem value="MEDIUM">Medium</SelectItem>
                      <SelectItem value="HIGH">High</SelectItem>
                      <SelectItem value="URGENT">Urgent</SelectItem>
                    </SelectContent>
                  </Select>
                )} />
              </Field>
            </div>

            {/* Project & Subproject Selectors */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Project">
                <Controller control={control} name="projectId" render={({ field }) => (
                  <Select
                    value={field.value || "none"}
                    onValueChange={(val: string) => {
                      field.onChange(val === "none" ? "" : val);
                      setValue("subprojectId", "", { shouldDirty: true });
                    }}
                  >
                    <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No project</SelectItem>
                      {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )} />
              </Field>

              <Field>
                <div className="flex items-center justify-between">
                  <Label>Subproject (Module)</Label>
                  {watchProjectId && (
                    <button
                      type="button"
                      onClick={() => setQuickAddOpen(true)}
                      className="text-xs text-primary hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" /> Quick Add
                    </button>
                  )}
                </div>
                <Controller control={control} name="subprojectId" render={({ field }) => (
                  <Select
                    value={field.value || "none"}
                    onValueChange={(val: string) => field.onChange(val === "none" ? "" : val)}
                    disabled={!watchProjectId}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={watchProjectId ? "Select subproject" : "Select project first"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">General / No Subproject</SelectItem>
                      {subprojects.map((sp) => (
                        <SelectItem key={sp.id} value={sp.id}>↳ {sp.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )} />
              </Field>
            </div>

            <Field label="Primary Assignee">
              <Controller control={control} name="assigneeId" render={({ field }) => (
                <Select value={field.value || "unassigned"} onValueChange={(val: string) => field.onChange(val === "unassigned" ? "" : val)}>
                  <SelectTrigger><SelectValue placeholder="Assign to" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    {users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              )} />
            </Field>

            <div className="relative">
              <MultiAssigneePicker
                users={users}
                value={coAssignees}
                onChange={setCoAssignees}
                label="Additional Assignees"
                placeholder="Select additional team members…"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Start Date">
                <Input {...register("startDate")} type="date" />
              </Field>
              <Field label="Due Date">
                <Input {...register("dueDate")} type="date" />
              </Field>
            </div>
            <Field label="Description">
              <Textarea {...register("description")} rows={2} placeholder="Task details..." />
            </Field>
            <Field label="Objective">
              <Textarea {...register("objective")} rows={2} placeholder="Core goal or objective..." />
            </Field>
            <Field label="Requirements">
              <Textarea {...register("requirements")} rows={2} placeholder="Key requirements..." />
            </Field>
            <Field label="Deliverables">
              <Textarea {...register("deliverables")} rows={2} placeholder="Expected deliverables..." />
            </Field>
            <Field label="Notes">
              <Textarea {...register("notes")} rows={2} placeholder="Additional notes..." />
            </Field>
            <Field label={<>Assignment Note <span className="text-muted-foreground text-xs">(visible to assignee)</span></>}>
              <Textarea {...register("assignmentNote")} rows={2} placeholder="Reminder or instruction for the assignee…" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={isPending} className="font-semibold">Create Task</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <QuickAddSubprojectDialog
        open={quickAddOpen}
        onOpenChange={setQuickAddOpen}
        project={projects.find((p) => p.id === watchProjectId) ?? null}
        onCreated={(created) => setValue("subprojectId", created.id, { shouldDirty: true })}
      />
    </>
  );
}
