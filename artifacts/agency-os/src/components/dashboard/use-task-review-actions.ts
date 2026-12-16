import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetDashboardStatsQueryKey, getListTasksQueryKey } from "@workspace/api-client-react";
import { toast } from "sonner";
import { apiJson, errorMessage } from "@/lib/api-fetch";

/**
 * Task status changes from the dashboards (start, send for review, approve, send back).
 * Each task is tracked on its own, so acting on one task never re-enables another, and a second click on
 * the same task while its request is running is ignored.
 */
export function useTaskReviewActions(onChanged?: () => void) {
  const qc = useQueryClient();
  const inFlight = useRef<Set<string>>(new Set());
  const [actingTaskIds, setActingTaskIds] = useState<ReadonlySet<string>>(new Set());

  const run = useCallback(
    async (taskId: string, body: Record<string, unknown>, success: string, failure: string) => {
      if (inFlight.current.has(taskId)) return;
      inFlight.current.add(taskId);
      setActingTaskIds(new Set(inFlight.current));
      try {
        await apiJson(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body });
        toast.success(success);
        onChanged?.();
        qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
        qc.invalidateQueries({ queryKey: getGetDashboardStatsQueryKey() });
      } catch (err: unknown) {
        toast.error(errorMessage(err, failure));
      } finally {
        inFlight.current.delete(taskId);
        setActingTaskIds(new Set(inFlight.current));
      }
    },
    [qc, onChanged],
  );

  const updateStatus = useCallback(
    (taskId: string, status: string) => {
      const success =
        status === "IN_REVIEW"
          ? "Task sent for review! Your manager will review and approve it."
          : status === "IN_PROGRESS"
            ? "Task moved to In Progress!"
            : status === "TODO"
              ? "Task moved back to To Do!"
              : "Task updated successfully!";
      return run(taskId, { status }, success, "Failed to update task");
    },
    [run],
  );

  const approveTask = useCallback(
    (taskId: string) => run(taskId, { status: "DONE", approvalStatus: "APPROVED" }, "Task approved and marked as Done!", "Failed to approve task"),
    [run],
  );

  const requestChanges = useCallback(
    (taskId: string, rejectionReason?: string) =>
      run(
        taskId,
        {
          status: "IN_PROGRESS",
          notes: rejectionReason || undefined,
          assignmentNote: rejectionReason || undefined,
          rejectionReason: rejectionReason || undefined,
        },
        "Task sent back to In Progress for revisions.",
        "Failed to send task back",
      ),
    [run],
  );

  return { actingTaskIds, updateStatus, approveTask, requestChanges };
}
