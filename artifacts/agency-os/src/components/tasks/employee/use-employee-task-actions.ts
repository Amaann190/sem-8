import { toast } from "sonner";
import type { TaskInput } from "@workspace/api-client-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { isCompletedTask } from "../task-constants";
import { buildProgressPatch, buildRequestPatch, hasChanges } from "../task-form-payload";
import { useTaskMutations } from "../use-task-data";
import type { TaskRow } from "../task-types";

interface Options {
  canViewProjects: boolean;
  /** The task a dialog was opened for, as it was when the dialog opened (the baseline for "what changed"). */
  baseline: TaskRow | null;
  closeRequest: () => void;
  closeEditRequest: () => void;
  closeEditApproved: () => void;
}

const STATUS_MESSAGE: Record<string, string> = {
  IN_REVIEW: "Task sent for review! Your manager will review and approve it.",
  IN_PROGRESS: "Task moved to In Progress!",
  TODO: "Task moved back to To Do!",
  BLOCKED: "Task marked as Blocked.",
};

/** Every write the employee task workspace makes. Failures toast once (see `useTaskMutations`). */
export function useEmployeeTaskActions(o: Options) {
  const confirm = useConfirm();
  const { create, update, remove, patchTask } = useTaskMutations();

  const submitRequest = (input: TaskInput) => {
    if (create.isPending) return;
    create.mutate({ data: input }, {
      onSuccess: () => {
        toast.success("Task Request Submitted. Waiting for Admin Approval.");
        o.closeRequest();
      },
    });
  };

  /** Employees never complete a task themselves: "Done" becomes "Send for review". */
  const changeStatus = (taskId: string, newStatus: string) => {
    if (update.isPending) return;
    const status = isCompletedTask(newStatus) ? "IN_REVIEW" : newStatus;
    patchTask(taskId, { status }, {
      onSuccess: () => toast.success(STATUS_MESSAGE[status] ?? "Task status updated"),
    });
  };

  const saveRequestEdit = (form: FormData) => {
    if (!o.baseline || update.isPending) return;
    const patch = buildRequestPatch(o.baseline, form, o.canViewProjects);
    if (!hasChanges(patch)) {
      toast.info("No changes to save");
      o.closeEditRequest();
      return;
    }
    patchTask(o.baseline.id, patch, {
      onSuccess: () => {
        toast.success("Task request updated successfully!");
        o.closeEditRequest();
      },
    });
  };

  const saveProgress = (values: { description: string; status: string; deliverables: string }) => {
    if (!o.baseline || update.isPending) return;
    const patch = buildProgressPatch(o.baseline, values);
    if (!hasChanges(patch)) {
      toast.info("No changes to save");
      o.closeEditApproved();
      return;
    }
    patchTask(o.baseline.id, patch, {
      onSuccess: () => {
        toast.success(patch.status === "IN_REVIEW" ? "Task sent for manager review!" : "Task updated successfully!");
        o.closeEditApproved();
      },
    });
  };

  const deleteRequest = async (task: TaskRow) => {
    if (remove.isPending) return;
    const ok = await confirm({ title: `Delete task request "${task.title}"?`, description: "This deletes the request.", confirmLabel: "Delete" });
    if (!ok) return;
    remove.mutate({ id: task.id }, { onSuccess: () => toast.success("Task request deleted successfully") });
  };

  return {
    submitRequest, changeStatus, saveRequestEdit, saveProgress, deleteRequest,
    isCreatePending: create.isPending,
    isUpdatePending: update.isPending,
    isDeletePending: remove.isPending,
  };
}
