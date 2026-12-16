import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getListTasksQueryKey,
  useCreateTask,
  useDeleteTask,
  useUpdateTask,
} from "@workspace/api-client-react";
import type { TaskInput } from "@workspace/api-client-react";
import { apiJson, errorMessage, extractErrorMessage } from "@/lib/api-fetch";
import type { TaskPatch } from "./task-form-payload";
import type { SubprojectItem } from "./task-types";

/** The server's own message for a failed call (generated hooks keep the body in `error.data`). */
export function taskErrorMessage(err: unknown, fallback: string): string {
  const data = (err as { data?: unknown } | null)?.data;
  if (data) {
    const fromBody = extractErrorMessage(data, "");
    if (fromBody) return fromBody;
  }
  return errorMessage(err, fallback);
}

/**
 * Create / update / delete for tasks. The failure toast lives HERE only (callers add success handling through the
 * per-call options), so a failed save shows one toast, not two. `isPending` on each mutation guards double clicks.
 */
export function useTaskMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: getListTasksQueryKey() });

  const create = useCreateTask({
    mutation: {
      onSuccess: refresh,
      onError: (err) => toast.error(taskErrorMessage(err, "Failed to create task")),
    },
  });
  const update = useUpdateTask({
    mutation: {
      onSuccess: refresh,
      onError: (err) => toast.error(taskErrorMessage(err, "Failed to update task")),
    },
  });
  const remove = useDeleteTask({
    mutation: {
      onSuccess: refresh,
      onError: (err) => toast.error(taskErrorMessage(err, "Failed to delete task")),
    },
  });

  /** Send a partial update. The generated body type wants a title; the server accepts a partial update. */
  const patchTask = (id: string, patch: TaskPatch, options?: Parameters<typeof update.mutate>[1]) =>
    update.mutate({ id, data: patch as TaskInput }, options);

  return { create, update, remove, patchTask, refresh };
}

/** Subprojects of one project (the per-project route; the all-projects route is shadowed by `/:id` on the server). */
export function useSubprojects(projectId: string | null | undefined, enabled = true) {
  const id = projectId && projectId !== "none" ? projectId : null;
  return useQuery<SubprojectItem[]>({
    queryKey: ["task-subprojects", id],
    queryFn: async () => {
      const rows = await apiJson<unknown>(`/api/projects/${id}/subprojects`);
      return Array.isArray(rows) ? (rows as SubprojectItem[]) : [];
    },
    enabled: enabled && id !== null,
  });
}
