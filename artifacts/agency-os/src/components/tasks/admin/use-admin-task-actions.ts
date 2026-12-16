import { useState } from "react";
import { toast } from "sonner";
import type { TaskInput } from "@workspace/api-client-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { isCompletedTask } from "../task-constants";
import { buildTaskPatch, hasChanges } from "../task-form-payload";
import { useTaskMutations } from "../use-task-data";
import type { TaskRow } from "../task-types";

interface Options {
  tasks: TaskRow[];
  userId?: string | null;
  isManager: boolean;
  /** The task a dialog was opened for, as it was when the dialog opened (the baseline for "what changed"). */
  baseline: TaskRow | null;
  rejectionReason: string;
  closeCreate: () => void;
  closeReject: () => void;
  closeModify: () => void;
  closeEdit: () => void;
}

/**
 * Every write the admin task workspace makes. Each action checks the response before it reports success (the
 * generated hooks throw on non-2xx and the failure toast is shown once, in `useTaskMutations`).
 */
export function useAdminTaskActions(o: Options) {
  const confirm = useConfirm();
  const { create, update, remove, patchTask } = useTaskMutations();
  const [isNotifying, setIsNotifying] = useState(false);

  const createTask = (input: TaskInput) => {
    if (create.isPending) return;
    create.mutate({ data: input }, {
      onSuccess: () => {
        toast.success("Task created successfully");
        o.closeCreate();
      },
    });
  };

  /** Drop a card on a column. Dropping where it already is does nothing. */
  const dropOnColumn = (taskId: string, newStatus: string) => {
    const task = o.tasks.find((t) => t.id === taskId);
    if (!task || update.isPending) return;
    let target = newStatus;
    if (!o.isManager && isCompletedTask(newStatus)) target = "IN_REVIEW";
    const sameColumn = task.status === target || (isCompletedTask(task.status) && isCompletedTask(target));
    if (sameColumn) return;
    if (target !== newStatus) toast.info("Task sent for review! Only managers can mark tasks as Done.");
    patchTask(taskId, { status: target });
  };

  /** The quick "done" button: managers complete the task, everyone else sends it for review. */
  const markDone = (task: TaskRow) => {
    if (update.isPending) return;
    if (o.isManager) {
      patchTask(task.id, { status: "DONE" }, { onSuccess: () => toast.success("Task completed!") });
    } else {
      patchTask(task.id, { status: "IN_REVIEW" }, {
        onSuccess: () => toast.success("Task sent for review. Only managers can mark tasks as Done."),
      });
    }
  };

  const approveReview = (task: TaskRow) => {
    if (!o.isManager || update.isPending) return;
    patchTask(task.id, { status: "DONE", approvalStatus: "APPROVED" }, {
      onSuccess: () => toast.success("Task approved and marked as Done!"),
    });
  };

  const requestRevisions = (task: TaskRow) => {
    if (!o.isManager || update.isPending) return;
    patchTask(task.id, { status: "IN_PROGRESS" }, {
      onSuccess: () => toast.success("Task sent back to In Progress for revisions."),
    });
  };

  /** Approve a request. The assignee is left alone (the server already made the requester the assignee). */
  const approveRequest = (task: TaskRow) => {
    if (update.isPending) return;
    const fillAssignee = task.assigneeId ? {} : { assigneeId: task.requestedBy || o.userId || null };
    patchTask(task.id, { approvalStatus: "APPROVED", ...fillAssignee }, {
      onSuccess: () => toast.success("Task request approved!"),
    });
  };

  const confirmReject = () => {
    if (!o.baseline || update.isPending) return;
    patchTask(o.baseline.id, { approvalStatus: "REJECTED", rejectionReason: o.rejectionReason.trim() || null }, {
      onSuccess: () => {
        toast.success("Task request rejected");
        o.closeReject();
      },
    });
  };

  const confirmModify = (form: FormData) => {
    if (!o.baseline || update.isPending) return;
    const patch = buildTaskPatch(o.baseline, form, { canMarkDone: o.isManager });
    patchTask(o.baseline.id, { ...patch, approvalStatus: "MODIFIED" }, {
      onSuccess: () => {
        toast.success("Task modified and approved!");
        o.closeModify();
      },
    });
  };

  const confirmEdit = (form: FormData) => {
    if (!o.baseline || update.isPending) return;
    const patch = buildTaskPatch(o.baseline, form, { canMarkDone: o.isManager });
    if (!hasChanges(patch)) {
      toast.info("No changes to save");
      o.closeEdit();
      return;
    }
    patchTask(o.baseline.id, patch, {
      onSuccess: () => {
        toast.success("Task updated successfully!");
        o.closeEdit();
      },
    });
  };

  const deleteTask = async (task: TaskRow) => {
    if (remove.isPending) return;
    const ok = await confirm({ title: `Delete task "${task.title}"?`, description: "This deletes the task.", confirmLabel: "Delete" });
    if (!ok) return;
    remove.mutate({ id: task.id }, { onSuccess: () => toast.success("Task deleted successfully") });
  };

  const notifyManagers = async () => {
    if (isNotifying) return;
    setIsNotifying(true);
    try {
      const data = await apiJson<{ totalToday?: number; totalOverdue?: number }>("/api/tasks/notify-daily-summary", { method: "POST" });
      toast.success(`Managers notified of all today's tasks (${data?.totalToday ?? 0} due today, ${data?.totalOverdue ?? 0} overdue)!`);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to notify managers"));
    } finally {
      setIsNotifying(false);
    }
  };

  return {
    createTask, dropOnColumn, markDone, approveReview, requestRevisions, approveRequest, confirmReject,
    confirmModify, confirmEdit, deleteTask, notifyManagers,
    isNotifying,
    isUpdatePending: update.isPending,
    isCreatePending: create.isPending,
  };
}
