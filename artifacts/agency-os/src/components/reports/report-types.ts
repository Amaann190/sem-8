/** Shapes of the work report API payloads (api-server routes/workReports.ts). */

export interface ProjectEntry {
  id: string;
  projectId: string;
  projectName: string;
  clientName: string;
  taskDescription: string;
  completionPercentage: number;
  hoursSpent: number;
  status: string;
  managerComment: string;
}

export interface ReportVersion {
  id: string;
  versionNumber: number;
  statusAtVersion: string;
  createdAt: string;
  changeSummary?: string | null;
  submittedByName?: string | null;
}

export interface ReportFieldChange {
  field: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface ReportAuditLog {
  id: string;
  actorName?: string | null;
  actorRole?: string | null;
  action: string;
  createdAt: string;
  managerComments?: string | null;
  fieldsChanged?: ReportFieldChange[] | null;
}

export interface WorkReport {
  id: string;
  userId: string;
  title?: string | null;
  period?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  employeeName?: string | null;
  employeeDesignation?: string | null;
  userEmail?: string | null;
  clientHandled?: string | null;
  projects?: unknown;
  selfAssessment?: string | null;
  summary?: string | null;
  status: string;
  currentVersion?: number | null;
  managerFeedback?: string | null;
  reopenRequested?: boolean | null;
  reopenReason?: string | null;
  updatedAt?: string | null;
  versions?: ReportVersion[];
  auditLogs?: ReportAuditLog[];
}

/** What the editor form edits and what is sent on save. */
export interface ReportFormData {
  title: string;
  period: string;
  startDate: string;
  endDate: string;
  employeeName: string;
  employeeDesignation: string;
  clientHandled: string;
  projects: ProjectEntry[];
  selfAssessment: string;
  summary: string;
}

/** Response of GET /api/work-reports/auto-fill (the route that is actually served). */
export interface AutoFillResponse {
  totalHours?: number;
  tasksCompletedCount?: number;
  tasksActiveCount?: number;
  tasksCompleted?: string;
}

/** The slice of a system project the editor's project picker needs. */
export interface SystemProject {
  id: string | number;
  name?: string | null;
  clientName?: string | null;
}
