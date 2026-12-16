/** Shapes of the /api/daily-ops responses (only the fields this screen reads). */
export interface DailyTaskItem { id: string; title: string; assigneeName?: string | null; status?: string | null }

export interface AgencyMetrics {
  completedToday?: number;
  inProgress?: number;
  overdueAtCutoff?: number;
  blocked?: number;
  missingOwner?: number;
  overdueTaskItems?: DailyTaskItem[];
  unassignedTaskItems?: DailyTaskItem[];
}

export interface EmployeeMetric {
  employeeId: string;
  employeeName: string;
  department?: string | null;
  completedByEmployeeToday: number;
  inProgress: number;
  pending: number;
  overdue: number;
  blocked: number;
  awaitingApproval: number;
}

export interface ClientMetric {
  clientId: string;
  clientName: string;
  activeProjects: number;
  completedToday: number;
  remainingTasks: number;
  overdueDeliverables: number;
  pendingApprovals: number;
  contentPublished: number;
  contentTotal: number;
}

export interface LiveData {
  agencyMetrics?: AgencyMetrics;
  employeeMetrics?: EmployeeMetric[];
  clientMetrics?: ClientMetric[];
  sourceMetadata?: { tasksWithoutEventHistory?: number; historyCoverageNote?: string };
}

export interface ReportSummary {
  id: string;
  reportingDate: string;
  version: number;
  deliveryStatus: string;
  triggerType: string;
  generatedAt: string;
}

export interface ReportDetail extends ReportSummary {
  cutoffTimestamp: string;
  timezone: string;
  consolidatedText: string;
}

export interface DeliveryLog {
  id: string;
  recipientName: string;
  channel: string;
  messageType: string;
  status: string;
  attemptCount: number;
  errorMessage?: string | null;
}

export interface DailyOpsSettings {
  credentialsStatus?: { telegramConfigured?: boolean; whatsappConfigured?: boolean };
  settings?: { schedulerEnabled?: boolean; telegramEnabled?: boolean; whatsappEnabled?: boolean; aiSummaryEnabled?: boolean };
}

export interface Recipient {
  id: string;
  name: string;
  channel: string;
  telegramChatId?: string | null;
  whatsappPhone?: string | null;
}

export type NewRecipient = {
  name: string;
  roleLabel: string;
  channel: string;
  telegramChatId: string;
  whatsappPhone: string;
};

/** A timestamp in IST, whatever the browser's zone. */
export const fmtIST = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
