import { clampHours, clampPercent } from "./report-period";
import type { ProjectEntry, ReportFormData, WorkReport } from "./report-types";

/** `crypto.randomUUID` only exists in secure contexts; fall back so the editor never throws on plain HTTP. */
export function newEntryId(): string {
  const c = typeof globalThis !== "undefined" ? (globalThis as { crypto?: Crypto }).crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/**
 * Normalise one stored project entry. A missing id gets a stable one derived from its position, so
 * re-normalising the same report never changes ids (manager project comments are matched by id).
 */
export function normalizeProject(raw: unknown, index: number): ProjectEntry {
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    id: text(p.id) || `entry-${index + 1}`,
    projectId: p.projectId ? String(p.projectId) : "none",
    projectName: text(p.projectName),
    clientName: text(p.clientName),
    taskDescription: text(p.taskDescription),
    completionPercentage: clampPercent(p.completionPercentage),
    hoursSpent: clampHours(p.hoursSpent),
    status: text(p.status) || "In Progress",
    managerComment: text(p.managerComment),
  };
}

export function blankProject(): ProjectEntry {
  return {
    id: newEntryId(),
    projectId: "none",
    projectName: "",
    clientName: "",
    taskDescription: "",
    completionPercentage: 0,
    hoursSpent: 0,
    status: "In Progress",
    managerComment: "",
  };
}

export function toFormData(report: Partial<WorkReport> | null | undefined): ReportFormData {
  const rawProjects = Array.isArray(report?.projects) ? (report?.projects as unknown[]) : [];
  return {
    title: report?.title || "",
    period: report?.period || "Monthly",
    startDate: report?.startDate || "",
    endDate: report?.endDate || "",
    employeeName: report?.employeeName || "",
    employeeDesignation: report?.employeeDesignation || "",
    clientHandled: report?.clientHandled || "",
    projects: rawProjects.map(normalizeProject),
    selfAssessment: report?.selfAssessment || "",
    summary: report?.summary || "",
  };
}

/** Changes whenever the server copy of a report changes (used to re-sync the form, and only then). */
export function reportSyncKey(report: Partial<WorkReport> | null | undefined): string {
  return report ? `${report.id}|${report.updatedAt ?? ""}|${report.status ?? ""}|${report.currentVersion ?? ""}` : "";
}

/** The body sent on save/submit: numbers clamped (0..100 %, hours >= 0 with 2 decimals). */
export function toPayload(form: ReportFormData): ReportFormData {
  return {
    ...form,
    projects: form.projects.map((p) => ({
      ...p,
      completionPercentage: clampPercent(p.completionPercentage),
      hoursSpent: clampHours(p.hoursSpent),
    })),
  };
}
