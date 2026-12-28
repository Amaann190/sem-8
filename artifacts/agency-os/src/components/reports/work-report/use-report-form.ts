import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";
import { blankProject, reportSyncKey, toFormData } from "../report-form";
import { computePeriodRange, isDateString, reportTitleFor, roundHours, validateDateRange } from "../report-period";
import type { AutoFillResponse, ProjectEntry, ReportFormData, WorkReport } from "../report-types";

/**
 * Editor form state. The form is re-synced from the server copy only when that copy really changes
 * (id, updatedAt, status, version), so a background refetch never wipes what the user is typing.
 */
export function useReportForm(report: WorkReport) {
  const [formData, setFormData] = useState<ReportFormData>(() => toFormData(report));
  const syncKey = reportSyncKey(report);
  const lastSynced = useRef(syncKey);

  useEffect(() => {
    if (lastSynced.current === syncKey) return;
    lastSynced.current = syncKey;
    setFormData(toFormData(report));
    // `report` is read through syncKey on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  const setField = useCallback(<K extends keyof ReportFormData>(key: K, value: ReportFormData[K]) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
  }, []);

  /** Changing the period recomputes start/end (and an untouched default title) around the current window. */
  const setPeriod = useCallback((period: string) => {
    setFormData((prev) => {
      const today = todayIST();
      const hasRange = isDateString(prev.startDate) && isDateString(prev.endDate);
      const todayInside = hasRange && prev.startDate <= today && today <= prev.endDate;
      const reference = todayInside ? today : isDateString(prev.startDate) ? prev.startDate : today;
      const range = computePeriodRange(period, reference);
      const titleWasAuto = !prev.title || prev.title === reportTitleFor(prev.period, prev.startDate);
      return { ...prev, period, ...range, title: titleWasAuto ? reportTitleFor(period, range.startDate) : prev.title };
    });
  }, []);

  const addProject = useCallback(() => {
    setFormData((prev) => ({ ...prev, projects: [...prev.projects, blankProject()] }));
  }, []);

  const removeProject = useCallback((id: string) => {
    setFormData((prev) => ({ ...prev, projects: prev.projects.filter((p) => p.id !== id) }));
  }, []);

  const updateProject = useCallback((id: string, patch: Partial<ProjectEntry>) => {
    setFormData((prev) => ({ ...prev, projects: prev.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  }, []);

  return { formData, setField, setPeriod, addProject, removeProject, updateProject, setFormData };
}

/**
 * "Auto-Fill from Tasks": reads the report owner's tasks and time logs for the report window and, when the
 * report has no project entries yet, adds one honest entry (counts and hours from the server, nothing invented).
 */
export function useReportAutoFill(
  reportId: string,
  formData: ReportFormData,
  setFormData: React.Dispatch<React.SetStateAction<ReportFormData>>,
) {
  const [isAutoFilling, setIsAutoFilling] = useState(false);

  const autoFill = async () => {
    const rangeError = validateDateRange(formData.startDate, formData.endDate);
    if (rangeError) {
      toast.error(rangeError);
      return;
    }
    setIsAutoFilling(true);
    try {
      const params = new URLSearchParams({ reportId, startDate: formData.startDate, endDate: formData.endDate });
      const data = await apiJson<AutoFillResponse>(`/api/work-reports/auto-fill?${params.toString()}`);
      const done = Number(data?.tasksCompletedCount) || 0;
      const active = Number(data?.tasksActiveCount) || 0;
      const hours = roundHours(Number(data?.totalHours) || 0);

      if (formData.projects.length > 0) {
        toast.info("This report already has project entries, so nothing was changed. Remove them to auto-fill again.");
        return;
      }
      if (done + active === 0 && hours === 0) {
        toast.info("No tasks or time logs were found for these dates, so nothing was filled.");
        return;
      }
      const total = done + active;
      const entry: ProjectEntry = {
        ...blankProject(),
        projectName: "Assigned tasks",
        taskDescription: data?.tasksCompleted || "",
        completionPercentage: total > 0 ? Math.round((done / total) * 100) : 0,
        hoursSpent: hours,
        status: total > 0 && done === total ? "Completed" : "In Progress",
      };
      setFormData((prev) => (prev.projects.length === 0 ? { ...prev, projects: [entry] } : prev));
      toast.success(`Added one entry: ${done} completed and ${active} open task(s), ${hours} hrs logged. Review it and fill in the project and client before saving.`);
    } catch (err: unknown) {
      toast.error(errorMessage(err, "Auto-fill failed"));
    } finally {
      setIsAutoFilling(false);
    }
  };

  return { autoFill, isAutoFilling };
}
