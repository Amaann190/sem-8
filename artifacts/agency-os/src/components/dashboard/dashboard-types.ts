/** Shapes of the parts of GET /api/dashboard/stats the dashboards read (the generated type is an open index signature). */

export interface DashboardAttachment {
  id: string;
  filename?: string | null;
  url?: string | null;
}

export interface ReviewTask {
  id: string;
  title?: string | null;
  assigneeName?: string | null;
  priority?: string | null;
  projectName?: string | null;
  description?: string | null;
  dueDate?: string | null;
  deliverables?: string | null;
  attachments?: DashboardAttachment[];
}

export interface MyTask {
  id: string;
  title?: string | null;
  status?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  projectName?: string | null;
}

export interface MyProject {
  id: string;
  name?: string | null;
  priority?: string | null;
  dueDate?: string | null;
  status?: string | null;
  completion?: number | null;
}

export interface DeadlineItem {
  id: string;
  type?: string | null;
  title?: string | null;
  extraInfo?: string | null;
  /** Project deadlines on the admin dashboard carry their client's name (the server also writes it into `extraInfo`). */
  clientName?: string | null;
  date?: string | null;
  overdue?: boolean;
}

export interface ActivityEntry {
  id: string;
  type?: string | null;
  message?: string | null;
  createdAt?: string | null;
}

export interface EmployeeSummary {
  completedTasks?: number;
  runningTasks?: number;
  approvedTasks?: number;
  overdueTasks?: number;
  tasksDueToday?: number;
}

export interface EmployeeStats {
  employeeName?: string | null;
  isManager?: boolean;
  myTasks?: MyTask[];
  myProjects?: MyProject[];
  assignedProjects?: MyProject[];
  myWorkSummary?: EmployeeSummary;
  employeeSummary?: EmployeeSummary;
  upcomingDeadlines?: DeadlineItem[];
  recentActivity?: ActivityEntry[];
  tasksInReview?: ReviewTask[];
}

export interface PipelineStage {
  stage: string;
  label: string;
  count: number;
  value?: number;
}

export interface AdminStats {
  isEmployee?: boolean;
  revenueCollected?: { currentMonth?: number; totalCollected?: number };
  outstandingRevenue?: number;
  quotationValue?: number;
  purchaseOrders?: { total?: number; pending?: number; approved?: number; completed?: number };
  tasksInReview?: ReviewTask[];
  businessSummary?: {
    clients?: { active?: number; total?: number; newThisMonth?: number };
    projects?: { running?: number; total?: number; completed?: number; startedThisMonth?: number; overdue?: number };
    tasks?: {
      dueToday?: number;
      pending?: number;
      inProgress?: number;
      inReview?: number;
      completed?: number;
      overdue?: number;
      total?: number;
    };
  };
  invoiceAnalytics?: { total?: number; paid?: number; sent?: number; overdue?: number; draft?: number };
  quotationAnalytics?: { total?: number; accepted?: number; sent?: number; draft?: number; rejected?: number };
  purchaseOrderAnalytics?: { total?: number; completed?: number; approved?: number; ordered?: number; pending?: number };
  projectHealth?: { onTrack?: number; atRisk?: number; delayed?: number; completed?: number };
  leadPipeline?: { stages?: PipelineStage[]; totalValue?: number };
  thisMonthOverview?: {
    projectsCreated?: number;
    projectsCompleted?: number;
    clientsAdded?: number;
    tasksCompleted?: number;
    invoicesGenerated?: number;
    quotationsGenerated?: number;
    purchaseOrdersCreated?: number;
    revenueCollected?: number;
  };
  quickInsights?: string[];
  upcomingDeadlines?: DeadlineItem[];
}

export interface RevenuePoint {
  month: string;
  amount: number;
}
