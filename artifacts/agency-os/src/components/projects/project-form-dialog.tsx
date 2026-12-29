import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import type { ClientOption, Project, AssignableUser } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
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
          <Field label="Project Name" error={errors.name?.message}>
            <Input
              {...register("name", { required: "Required", validate: (v) => v.trim().length > 0 || "Required" })}
              placeholder="Website Redesign"
              data-testid="project-name"
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Client">
              <Controller
                control={control}
                name="clientId"
                render={({ field }) => (
                  <Select value={field.value || "none"} onValueChange={(val) => field.onChange(val === "none" ? "" : val)}>
                    <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No client</SelectItem>
                      {clients.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>

            <Field label="Primary Assignee">
              <Controller
                control={control}
                name="assignedTo"
                render={({ field }) => (
                  <Select value={field.value || "none"} onValueChange={(val) => field.onChange(val === "none" ? "" : val)}>
                    <SelectTrigger><SelectValue placeholder="Assign employee" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {users.map((u) => (
                        <SelectItem key={u.id} value={u.id}>{u.name} ({u.systemRole})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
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
            <Field label="Status">
              <Controller control={control} name="status" render={({ field }) => (
                <Select value={field.value ?? "NOT_STARTED"} onValueChange={field.onChange}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v.label}</SelectItem>
                    ))}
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Start Date">
              <Input {...register("startDate", { deps: ["dueDate"] })} type="date" />
            </Field>
            <Field label="Due Date" error={errors.dueDate?.message}>
              <Input
                {...register("dueDate", { validate: (v) => validateProjectDates(getValues("startDate"), v) ?? true })}
                type="date"
                data-testid="project-due-date"
              />
            </Field>
          </div>

          <Field label="Assignment Description / Notes for Employee">
            <Textarea {...register("assignmentDescription")} rows={2} placeholder="Scope, requirements, or special instructions for the assigned employee..." />
          </Field>

          <Field label="General Description">
            <Textarea {...register("description")} rows={2} placeholder="General project overview..." />
          </Field>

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
