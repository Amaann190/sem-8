import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import type { ReportFormData, SystemProject, WorkReport } from "./report-types";

/** Prefix of every work-report query (list, detail and the dashboard's own list); invalidate this to refresh them all. */
export const WORK_REPORTS_KEY = ["/api/work-reports"] as const;

export function useWorkReports() {
  return useQuery<WorkReport[]>({
    queryKey: WORK_REPORTS_KEY,
    queryFn: () => apiJson<WorkReport[]>("/api/work-reports"),
  });
}

export function useWorkReport(reportId: string | null) {
  return useQuery<WorkReport>({
    queryKey: [...WORK_REPORTS_KEY, reportId],
    queryFn: () => apiJson<WorkReport>(`/api/work-reports/${encodeURIComponent(String(reportId))}`),
    enabled: !!reportId,
  });
}

/** Projects for the editor's project picker. A failure just leaves the picker empty. */
export function useSystemProjects(enabled: boolean) {
  return useQuery<SystemProject[]>({
    enabled,
    queryKey: ["/api/projects", "report-picker"],
    queryFn: async () => {
      try {
        const rows = await apiJson<SystemProject[]>("/api/projects");
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
  });
}

export type CreateDraftInput = {
  title: string;
  period: string;
  startDate: string;
  endDate: string;
  employeeName?: string;
  employeeDesignation?: string;
};

export function useCreateReportDraft(onCreated: (report: WorkReport) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateDraftInput) => apiJson<WorkReport>("/api/work-reports", { method: "POST", body: payload }),
    onSuccess: (report) => {
      toast.success("Work report draft created!");
      queryClient.invalidateQueries({ queryKey: WORK_REPORTS_KEY });
      onCreated(report);
    },
    onError: (err) => toast.error(errorMessage(err, "Failed to create report draft")),
  });
}

export function useDeleteReport(onDeleted?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reportId: string) => apiJson<{ message?: string }>(`/api/work-reports/${encodeURIComponent(reportId)}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Work report deleted.");
      queryClient.invalidateQueries({ queryKey: WORK_REPORTS_KEY });
      onDeleted?.();
    },
    onError: (err) => toast.error(errorMessage(err, "Failed to delete work report")),
  });
}

/** Every editor action on one report. Each one refreshes the report queries and toasts on success or failure. */
export function useReportActions(reportId: string, handlers: { onChangesRequested?: () => void; onReopenRequested?: () => void } = {}) {
  const queryClient = useQueryClient();
  const base = `/api/work-reports/${encodeURIComponent(reportId)}`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: WORK_REPORTS_KEY });
  const onError = (fallback: string) => (err: unknown) => toast.error(errorMessage(err, fallback));

  const saveDraft = useMutation({
    mutationFn: (form: ReportFormData) => apiJson<WorkReport>(base, { method: "PUT", body: form }),
    onSuccess: () => {
      toast.success("Work report draft saved.");
      refresh();
    },
    onError: onError("Failed to save draft"),
  });

  // Saves the latest form first and stops (no submit) when that save fails.
  const submit = useMutation({
    mutationFn: async (form: ReportFormData) => {
      await apiJson<WorkReport>(base, { method: "PUT", body: form });
      return apiJson<WorkReport>(`${base}/submit`, { method: "POST" });
    },
    onSuccess: (updated) => {
      toast.success(`Report ${updated?.status === "Resubmitted" ? "resubmitted" : "submitted"} successfully!`);
      refresh();
    },
    onError: onError("Failed to submit report"),
  });

  const markUnderReview = useMutation({
    mutationFn: () => apiJson<WorkReport>(`${base}/review-status`, { method: "POST" }),
    onSuccess: () => {
      toast.success("Report marked as Under Review");
      refresh();
    },
    onError: onError("Failed to update status"),
  });

  const approve = useMutation({
    mutationFn: () => apiJson<WorkReport>(`${base}/approve`, { method: "POST" }),
    onSuccess: () => {
      toast.success("Report approved!");
      refresh();
    },
    onError: onError("Failed to approve report"),
  });

  const requestChanges = useMutation({
    mutationFn: (input: { managerFeedback: string; projectComments: { projectId: string; comment: string }[] }) =>
      apiJson<WorkReport>(`${base}/request-changes`, { method: "POST", body: input }),
    onSuccess: () => {
      toast.success("Changes requested from employee.");
      handlers.onChangesRequested?.();
      refresh();
    },
    onError: onError("Failed to request changes"),
  });

  const requestReopen = useMutation({
    mutationFn: (reason: string) => apiJson<WorkReport>(`${base}/request-reopen`, { method: "POST", body: { reason } }),
    onSuccess: () => {
      toast.success("Reopening requested. Waiting for Manager approval.");
      handlers.onReopenRequested?.();
      refresh();
    },
    onError: onError("Failed to request reopening"),
  });

  const reviewReopen = useMutation({
    mutationFn: (action: "approve" | "reject") => apiJson<WorkReport>(`${base}/review-reopen`, { method: "POST", body: { action } }),
    onSuccess: (_, action) => {
      toast.success(`Reopen request ${action === "approve" ? "approved" : "rejected"}.`);
      refresh();
    },
    onError: onError("Failed to review reopening request"),
  });

  const toggleArchive = useMutation({
    mutationFn: (endpoint: "archive" | "restore") => apiJson<WorkReport>(`${base}/${endpoint}`, { method: "POST" }),
    onSuccess: (_, endpoint) => {
      toast.success(`Report ${endpoint === "archive" ? "archived" : "restored"}.`);
      refresh();
    },
    onError: onError("Failed to update report"),
  });

  return { saveDraft, submit, markUnderReview, approve, requestChanges, requestReopen, reviewReopen, toggleArchive };
}
