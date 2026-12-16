import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiJson } from "@/lib/api-fetch";
import { serverMessage } from "@/lib/server-error";

export interface ProjectRequest {
  id: string;
  title?: string | null;
  requestType?: string | null;
  status: string;
  projectName?: string | null;
  requesterName?: string | null;
  description?: string | null;
  adminNotes?: string | null;
  createdAt?: string | null;
}

const REQUESTS_KEY = ["project-requests", "all"] as const;

const DEFAULT_TITLES: Record<string, string> = {
  RESOURCE_NEEDED: "Resource Request",
  EXTENSION_NEEDED: "Deadline Extension Request",
};

/** Admin-side list of project requests plus the approve/reject mutation. Fetches only when `enabled`. */
export function useProjectRequestsAdmin(enabled: boolean) {
  const qc = useQueryClient();
  const query = useQuery<ProjectRequest[]>({
    queryKey: REQUESTS_KEY,
    enabled,
    queryFn: () => apiJson<ProjectRequest[]>("/api/projects/requests/all"),
  });

  const statusMutation = useMutation({
    mutationFn: (v: { requestId: string; status: "APPROVED" | "REJECTED"; adminNotes?: string }) =>
      apiJson(`/api/projects/requests/${v.requestId}/status`, {
        method: "PATCH",
        body: { status: v.status, adminNotes: v.adminNotes },
      }),
    onSuccess: (_d, v) => {
      toast.success(`Request ${v.status.toLowerCase()} successfully!`);
      return qc.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
    onError: (err: unknown) => toast.error(serverMessage(err, "Failed to update request")),
  });

  const requests = query.data ?? [];
  return {
    requests,
    pendingCount: requests.filter((r) => r.status === "PENDING").length,
    isLoading: query.isLoading,
    refetch: query.refetch,
    updateStatus: (requestId: string, status: "APPROVED" | "REJECTED", adminNotes?: string) =>
      statusMutation.mutate({ requestId, status, adminNotes }),
    updating: statusMutation.isPending,
  };
}

/** Employee-side: submit a resource / modification request for one project. */
export function useSubmitProjectRequest(onDone: () => void) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const submit = async (projectId: string, input: { requestType: string; title: string; description: string }) => {
    if (pending) return;
    setPending(true);
    try {
      await apiJson(`/api/projects/${projectId}/requests`, {
        method: "POST",
        body: {
          requestType: input.requestType,
          title: input.title.trim() || DEFAULT_TITLES[input.requestType] || "Modification Request",
          description: input.description.trim(),
        },
      });
      toast.success("Request submitted for admin review!");
      qc.invalidateQueries({ queryKey: REQUESTS_KEY });
      onDone();
    } catch (err: unknown) {
      toast.error(serverMessage(err, "Failed to submit request"));
    } finally {
      setPending(false);
    }
  };
  return { submit, pending };
}
