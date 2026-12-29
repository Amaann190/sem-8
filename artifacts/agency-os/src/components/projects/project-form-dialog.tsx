import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import type { ClientOption, Project, AssignableUser } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MultiAssigneePicker } from "@/components/common/MultiAssigneePicker";
import { STATUS_CONFIG, type ProjectPatch } from "./project-config";
import { validateProjectDates } from "./project-logic";
import { valuesChanged } from "@/lib/unsaved-changes";

interface ProjectFormData {
  name: string;
  description: string;
  clientId: string;
  status: string;
  priority: string;
  startDate: string;
  dueDate: string;
  assignedTo: string;
  assignmentDescription: string;
}

const EMPTY: ProjectFormData = {
  name: "", description: "", clientId: "", status: "NOT_STARTED", priority: "MEDIUM",
  startDate: "", dueDate: "", assignedTo: "", assignmentDescription: "",
};

const day = (v?: string | null) => (v ? v.split("T")[0] : "");

function toForm(p: Project): ProjectFormData {
  return {
    name: p.name,
    description: p.description ?? "",
    clientId: p.clientId ?? "",
    status: p.status ?? "NOT_STARTED",
    priority: p.priority ?? "MEDIUM",
    startDate: day(p.startDate),
    dueDate: day(p.dueDate),
    assignedTo: p.assignedTo ?? "",
    assignmentDescription: p.assignmentDescription ?? "",
  };
}

const orNull = (v: string | undefined) => (v && v !== "none" ? v : null);

/** Create / edit project dialog. `project` is the project being edited, or null to create. */
export function ProjectFormDialog({
  open,
  onOpenChange,
  project,
  clients,
  users,
  saving,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: Project | null;
  clients: ClientOption[];
  users: AssignableUser[];
  saving: boolean;
  onSubmit: (data: ProjectPatch & { name: string }, editId: string | null) => void;
}) {
  const { register, handleSubmit, control, reset, getValues, formState: { errors, isDirty } } = useForm<ProjectFormData>({
    defaultValues: EMPTY,
  });
  const [coAssignees, setCoAssignees] = useState<string[]>([]);
  const [initialCoAssignees, setInitialCoAssignees] = useState<string[]>([]);

  // Seed the form every time the dialog opens (for the project being edited, or blank for a new one).
  useEffect(() => {
    if (!open) return;
    reset(project ? toForm(project) : EMPTY);
    const team = project && Array.isArray(project.coAssignees) ? project.coAssignees : [];
    setCoAssignees(team);
    setInitialCoAssignees(team);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project?.id]);

  const submit = (data: ProjectFormData) => {
    if (saving) return;
    onSubmit(
      {
        name: data.name.trim(),
        description: data.description || null,
        status: data.status || "NOT_STARTED",
        priority: data.priority || "MEDIUM",
        clientId: orNull(data.clientId),
        startDate: data.startDate || null,
        dueDate: data.dueDate || null,
        assignedTo: orNull(data.assignedTo),
        assignmentDescription: data.assignmentDescription || null,
        coAssignees,
      },
      project?.id ?? null,
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={isDirty || valuesChanged(initialCoAssignees, coAssignees)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{project ? "Edit Project" : "New Project"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(submit)} className="space-y-4 mt-2">
          <div className="space-y-1.5">
            <Label>Project Name</Label>
            <Input aria-label="Project Name"
              {...register("name", { required: "Required", validate: (v) => v.trim().length > 0 || "Required" })}
              placeholder="Website Redesign"
              data-testid="project-name"
              aria-invalid={!!errors.name}
            />
            {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Client</Label>
              <Controller
                control={control}
                name="clientId"
                render={({ field }) => (
                  <Select value={field.value || "none"} onValueChange={(val) => field.onChange(val === "none" ? "" : val)}>
                    <SelectTrigger aria-label="Client"><SelectValue placeholder="Select client" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No client</SelectItem>
                      {clients.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Primary Assignee</Label>
              <Controller
                control={control}
                name="assignedTo"
                render={({ field }) => (
                  <Select value={field.value || "none"} onValueChange={(val) => field.onChange(val === "none" ? "" : val)}>
                    <SelectTrigger aria-label="Primary Assignee"><SelectValue placeholder="Assign employee" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {users.map((u) => (
                        <SelectItem key={u.id} value={u.id}>{u.name} ({u.systemRole})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          </div>

          <div className="relative">
            <MultiAssigneePicker
              users={users.map((u) => ({ id: u.id, name: u.name, systemRole: u.systemRole ?? undefined }))}
              value={coAssignees}
              onChange={setCoAssignees}
              label="Additional Assignees"
              placeholder="Select additional team members…"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Controller control={control} name="status" render={({ field }) => (
                <Select value={field.value ?? "NOT_STARTED"} onValueChange={field.onChange}>
                  <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )} />
            </div>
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Start Date</Label>
              <Input aria-label="Start Date" {...register("startDate", { deps: ["dueDate"] })} type="date" />
            </div>
            <div className="space-y-1.5">
              <Label>Due Date</Label>
              <Input aria-label="Due Date"
                {...register("dueDate", { validate: (v) => validateProjectDates(getValues("startDate"), v) ?? true })}
                type="date"
                aria-invalid={!!errors.dueDate}
                data-testid="project-due-date"
              />
              {errors.dueDate && <p className="text-xs text-destructive">{errors.dueDate.message}</p>}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Assignment Description / Notes for Employee</Label>
            <Textarea aria-label="Assignment Description / Notes for Employee" {...register("assignmentDescription")} rows={2} placeholder="Scope, requirements, or special instructions for the assigned employee..." />
          </div>

          <div className="space-y-1.5">
            <Label>General Description</Label>
            <Textarea aria-label="General Description" {...register("description")} rows={2} placeholder="General project overview..." />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving} data-testid="save-project-btn">
              {project ? "Save Changes" : "Create Project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
