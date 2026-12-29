import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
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
import { MultiAssigneePicker } from "@/components/common/MultiAssigneePicker";
import { COLUMNS, isCompletedTask } from "../task-constants";
import { dayInputValue } from "../task-dates";
import { TaskDeliverablesUploader } from "../task-deliverables-uploader";
import { useSubprojects } from "../use-task-data";
import type { ProjectOption, TaskRow, TaskUser } from "../task-types";
import { QuickAddSubprojectDialog } from "./quick-add-subproject-dialog";
import { typedTextChanged, valuesChanged } from "@/lib/unsaved-changes";

interface Props {
  /** "edit" = change an existing task; "modify" = change a request and approve it in the same save. */
  variant: "modify" | "edit";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The live task (refetched), used for display and for the attachments list. */
  task: TaskRow | null;
  projects: ProjectOption[];
  users: TaskUser[];
  /** Managers may set a task to Done; everyone else sends it for review. */
  isManager: boolean;
  isPending: boolean;
  onSubmit: (form: FormData) => void;
  /** Files were added or removed: refresh the task list. */
  onAttachmentsChanged: () => void;
}

const TEXT = {
  modify: { title: "Modify & Approve Task Request", submit: "Modify & Approve" },
  edit: { title: "Edit Task", submit: "Save Changes" },
} as const;

/**
 * The admin "Edit Task" and "Modify & Approve" dialogs. They share every field; the dialog keeps its own copy
 * of the controlled values (project, assignee, status, deliverables, ...) and hands the whole form to `onSubmit`,
 * which turns it into a changed-fields-only update. Each dialog has its OWN deliverables value, so opening Edit
 * never shows or sends the Modify dialog's text.
 */
export function TaskEditDialog({
  variant, open, onOpenChange, task, projects, users, isManager, isPending, onSubmit, onAttachmentsChanged,
}: Props) {
  const text = TEXT[variant];
  const baseDone = isCompletedTask(task?.status);
  // Non-managers cannot choose Done in the Edit dialog (a task that is already Done keeps its status).
  const restrictDone = variant === "edit" && !isManager;

  const [projectId, setProjectId] = useState("none");
  const [subprojectId, setSubprojectId] = useState("none");
  const [assigneeId, setAssigneeId] = useState("unassigned");
  const [status, setStatus] = useState("TODO");
  const [priority, setPriority] = useState("MEDIUM");
  const [coAssignees, setCoAssignees] = useState<string[]>([]);
  const [deliverables, setDeliverables] = useState("");
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const chosen = { projectId, subprojectId, assigneeId, status, priority, coAssignees, deliverables };
  const [initial, setInitial] = useState(chosen);
  const { data: subprojects = [] } = useSubprojects(projectId, open);

  // Load the form state when the dialog opens for a task (not on every refetch of the task list).
  useEffect(() => {
    if (!open || !task) return;
    const seed: typeof chosen = {
      projectId: task.projectId || "none",
      subprojectId: task.subprojectId || "none",
      assigneeId: task.assigneeId || "unassigned",
      status: isCompletedTask(task.status) ? "DONE" : task.status || "TODO",
      priority: task.priority || "MEDIUM",
      coAssignees: Array.isArray(task.coAssignees) ? task.coAssignees : [],
      deliverables: task.deliverables || "",
    };
    setInitial(seed);
    setCoAssignees(seed.coAssignees);
    setProjectId(seed.projectId);
    setSubprojectId(seed.subprojectId);
    setAssigneeId(seed.assigneeId);
    setStatus(seed.status);
    setPriority(seed.priority);
    setDeliverables(seed.deliverables);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task?.id]);

  const hasProject = projectId !== "" && projectId !== "none";

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        unsavedChanges={() => valuesChanged(initial, chosen) || typedTextChanged(formRef.current)}
      >
        <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{text.title}</DialogTitle>
          </DialogHeader>
          <form
            ref={formRef}
            key={`${variant}-${task?.id ?? "empty"}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (isPending) return;
              onSubmit(new FormData(e.currentTarget));
            }}
            className="space-y-4 mt-2"
          >
            <Field label="Title" required>
              <Input name="title" defaultValue={task?.title || ""} required />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field
                label="Status"
                hint={restrictDone && 'Completed tasks require manager approval. Select "Send for Review" when finished.'}
              >
                <Select
                  value={status}
                  onValueChange={(val: string) => {
                    if (restrictDone && isCompletedTask(val) && !baseDone) {
                      setStatus("IN_REVIEW");
                      toast.info("Completed tasks require manager approval. Selected 'Send for Review'.");
                    } else {
                      setStatus(val);
                    }
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {COLUMNS.filter((c) => !restrictDone || c.key !== "DONE" || baseDone).map((c) => (
                      <SelectItem key={c.key} value={c.key}>
                        {restrictDone && c.key === "IN_REVIEW" ? "Send for Review" : c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Priority">
                <Select value={priority} onValueChange={setPriority}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LOW">Low</SelectItem>
                    <SelectItem value="MEDIUM">Medium</SelectItem>
                    <SelectItem value="HIGH">High</SelectItem>
                    <SelectItem value="URGENT">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            {/* Project & Subproject */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Project">
                <Select
                  value={projectId}
                  onValueChange={(val: string) => {
                    setProjectId(val);
                    setSubprojectId("none");
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No project</SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <div className="flex items-center justify-between">
                  <Label>Subproject (Module)</Label>
                  {hasProject && (
                    <button
                      type="button"
                      onClick={() => setQuickAddOpen(true)}
                      className="text-xs text-primary hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" /> Quick Add
                    </button>
                  )}
                </div>
                <Select value={subprojectId} onValueChange={setSubprojectId} disabled={!hasProject}>
                  <SelectTrigger>
                    <SelectValue placeholder={hasProject ? "Select subproject" : "Select project first"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">General / No Subproject</SelectItem>
                    {subprojects.map((sp) => (
                      <SelectItem key={sp.id} value={sp.id}>↳ {sp.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            {/* Hidden fields: the selects above are not native inputs, so the form reads these. */}
            <input type="hidden" name="status" value={status} />
            <input type="hidden" name="priority" value={priority} />
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="subprojectId" value={subprojectId} />
            <input type="hidden" name="assigneeId" value={assigneeId} />
            <input type="hidden" name="coAssignees" value={JSON.stringify(coAssignees)} />

            <Field label="Primary Assignee">
              <Select value={assigneeId} onValueChange={setAssigneeId}>
                <SelectTrigger><SelectValue placeholder="Assign to" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {/* a deactivated current assignee stays visible so the select is not blank */}
                  {task?.assigneeId && !users.some((u) => u.id === task.assigneeId) && (
                    <SelectItem value={task.assigneeId}>{task.assigneeName || "Current assignee (inactive)"}</SelectItem>
                  )}
                  {users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                </SelectContent>
              </Select>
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
                <Input name="startDate" type="date" defaultValue={dayInputValue(task?.startDate)} />
              </Field>
              <Field label="Due Date">
                <Input name="dueDate" type="date" defaultValue={dayInputValue(task?.dueDate)} />
              </Field>
            </div>
            <Field label="Description">
              <Textarea name="description" rows={2} defaultValue={task?.description || ""} />
            </Field>
            <Field label="Objective">
              <Textarea name="objective" rows={2} defaultValue={task?.objective || ""} />
            </Field>
            <Field label="Requirements">
              <Textarea name="requirements" rows={2} defaultValue={task?.requirements || ""} />
            </Field>

            {/* Work & Design Deliverables Upload Section */}
            <TaskDeliverablesUploader
              taskId={task?.id}
              initialAttachments={task?.attachments ?? undefined}
              deliverableLink={deliverables}
              onDeliverableLinkChange={setDeliverables}
              onAttachmentsChange={onAttachmentsChanged}
            />

            <Field label="Deliverables (Notes or External Link)">
              <Textarea
                name="deliverables"
                rows={2}
                value={deliverables}
                onChange={(e) => setDeliverables(e.target.value)}
                placeholder="Link or details of expected deliverables..."
              />
            </Field>
            <Field label="Notes">
              <Textarea name="notes" rows={2} defaultValue={task?.notes || ""} />
            </Field>
            <Field label={<>Assignment Note <span className="text-muted-foreground text-xs">(reminder for assignee)</span></>}>
              <Textarea name="assignmentNote" rows={2} defaultValue={task?.assignmentNote || ""} placeholder="Instruction or reminder for the assignee…" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={isPending} className="font-semibold">{text.submit}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <QuickAddSubprojectDialog
        open={quickAddOpen}
        onOpenChange={setQuickAddOpen}
        project={projects.find((p) => p.id === projectId) ?? null}
        onCreated={(created) => setSubprojectId(created.id)}
      />
    </>
  );
}
