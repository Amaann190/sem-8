import type { TaskInput } from "@workspace/api-client-react";
import { useAuth } from "@/App";
import { isManagerOrAdminRole } from "@/lib/permissions";
import { CreateTaskDialog } from "./dialogs/create-task-dialog";
import { RejectTaskDialog } from "./dialogs/reject-task-dialog";
import { TaskEditDialog } from "./dialogs/task-edit-dialog";
import type { ProjectOption, TaskRow, TaskUser } from "./task-types";

interface TaskActionDialogsProps {
  projects: ProjectOption[];
  /** People who can be assigned (active users only). */
  users: TaskUser[];
  /** The task the reject / modify / edit dialogs act on (live copy from the task list). */
  selectedTask: TaskRow | null;
  isUpdatePending: boolean;
  onAttachmentsChanged: () => void;

  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  defaultStatus: string;
  onCreateSubmit: (data: TaskInput) => void;
  isCreatePending: boolean;

  rejectDialogOpen: boolean;
  setRejectDialogOpen: (open: boolean) => void;
  rejectionReasonText: string;
  setRejectionReasonText: (text: string) => void;
  onConfirmReject: () => void;

  modifyDialogOpen: boolean;
  setModifyDialogOpen: (open: boolean) => void;
  onConfirmModify: (form: FormData) => void;

  adminEditDialogOpen: boolean;
  setAdminEditDialogOpen: (open: boolean) => void;
  onConfirmAdminEdit: (form: FormData) => void;
}

/** The admin task dialogs: New Task, Reject, Modify & Approve and Edit Task. */
export function TaskActionDialogs(props: TaskActionDialogsProps) {
  const { user } = useAuth();
  const isManager = isManagerOrAdminRole(user);

  return (
    <>
      <CreateTaskDialog
        open={props.dialogOpen}
        onOpenChange={props.setDialogOpen}
        defaultStatus={props.defaultStatus}
        projects={props.projects}
        users={props.users}
        onSubmit={props.onCreateSubmit}
        isPending={props.isCreatePending}
      />

      <RejectTaskDialog
        open={props.rejectDialogOpen}
        onOpenChange={props.setRejectDialogOpen}
        taskTitle={props.selectedTask?.title}
        reason={props.rejectionReasonText}
        onReasonChange={props.setRejectionReasonText}
        onConfirm={props.onConfirmReject}
        isPending={props.isUpdatePending}
      />

      <TaskEditDialog
        variant="modify"
        open={props.modifyDialogOpen}
        onOpenChange={props.setModifyDialogOpen}
        task={props.selectedTask}
        projects={props.projects}
        users={props.users}
        isManager={isManager}
        isPending={props.isUpdatePending}
        onSubmit={props.onConfirmModify}
        onAttachmentsChanged={props.onAttachmentsChanged}
      />

      <TaskEditDialog
        variant="edit"
        open={props.adminEditDialogOpen}
        onOpenChange={props.setAdminEditDialogOpen}
        task={props.selectedTask}
        projects={props.projects}
        users={props.users}
        isManager={isManager}
        isPending={props.isUpdatePending}
        onSubmit={props.onConfirmAdminEdit}
        onAttachmentsChanged={props.onAttachmentsChanged}
      />
    </>
  );
}
