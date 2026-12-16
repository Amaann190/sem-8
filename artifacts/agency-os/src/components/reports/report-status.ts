import { getExplicitUserModules, isManagerOrAdminRole, isSuperAdminRole } from "@/lib/permissions";

/**
 * Work report statuses exactly as the server writes them (api-server routes/workReports.ts):
 * "Draft", "Submitted", "Resubmitted", "Under Review", "Needs Changes", "Approved", "Archived".
 * Every screen that reads or compares a report status must use this module, never a literal.
 */
export const REPORT_STATUS = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  RESUBMITTED: "Resubmitted",
  UNDER_REVIEW: "Under Review",
  NEEDS_CHANGES: "Needs Changes",
  APPROVED: "Approved",
  ARCHIVED: "Archived",
} as const;

export type ReportStatus = (typeof REPORT_STATUS)[keyof typeof REPORT_STATUS];

const ALL_STATUSES: readonly ReportStatus[] = Object.values(REPORT_STATUS);

/** Waiting on a manager. */
export const PENDING_REVIEW_STATUSES: readonly ReportStatus[] = [
  REPORT_STATUS.SUBMITTED,
  REPORT_STATUS.RESUBMITTED,
  REPORT_STATUS.UNDER_REVIEW,
];

/**
 * Approve and Request Changes are accepted by the server only from these statuses (routes/workReports.ts
 * ACTION_FROM.approve / ACTION_FROM["request-changes"]); from anything else it answers 409 INVALID_TRANSITION.
 */
export const REVIEWABLE_STATUSES: readonly ReportStatus[] = [
  REPORT_STATUS.SUBMITTED,
  REPORT_STATUS.RESUBMITTED,
  REPORT_STATUS.UNDER_REVIEW,
];

/** The employee can still edit and (re)submit. */
export const OWNER_EDITABLE_STATUSES: readonly ReportStatus[] = [REPORT_STATUS.DRAFT, REPORT_STATUS.NEEDS_CHANGES];

/** A manager can mark these "Under Review". */
export const MARKABLE_UNDER_REVIEW_STATUSES: readonly ReportStatus[] = [REPORT_STATUS.SUBMITTED, REPORT_STATUS.RESUBMITTED];

/**
 * Map a status string to the canonical spelling. Tolerates the old upper-case / snake_case spellings
 * ("SUBMITTED", "NEEDS_CHANGES") so a stray value never silently counts as nothing.
 */
export function normalizeReportStatus(raw: unknown): ReportStatus | "" {
  if (typeof raw !== "string") return "";
  const key = raw.trim().replace(/[_\s]+/g, " ").toLowerCase();
  return ALL_STATUSES.find((s) => s.toLowerCase() === key) ?? "";
}

export function isPendingReview(status: unknown): boolean {
  return PENDING_REVIEW_STATUSES.includes(normalizeReportStatus(status) as ReportStatus);
}

export function isOwnerEditable(status: unknown): boolean {
  return OWNER_EDITABLE_STATUSES.includes(normalizeReportStatus(status) as ReportStatus);
}

/**
 * Show Approve / Request Changes only when the server would accept them: a manager, not the report's own author
 * (403 SELF_APPROVAL_FORBIDDEN) and a status in REVIEWABLE_STATUSES.
 */
export function canReviewReport(status: unknown, isManager: boolean, isOwner: boolean): boolean {
  return isManager && !isOwner && REVIEWABLE_STATUSES.includes(normalizeReportStatus(status) as ReportStatus);
}

/** Per-status counts for the dashboard and the list header. */
export function countReportsByStatus(reports: ReadonlyArray<{ status?: unknown }>) {
  let pendingReview = 0;
  let needsChanges = 0;
  let approved = 0;
  let draft = 0;
  let archived = 0;
  for (const r of reports) {
    const s = normalizeReportStatus(r.status);
    if (PENDING_REVIEW_STATUSES.includes(s as ReportStatus)) pendingReview += 1;
    else if (s === REPORT_STATUS.NEEDS_CHANGES) needsChanges += 1;
    else if (s === REPORT_STATUS.APPROVED) approved += 1;
    else if (s === REPORT_STATUS.ARCHIVED) archived += 1;
    else if (s === REPORT_STATUS.DRAFT) draft += 1;
  }
  return { total: reports.length, pendingReview, needsChanges, approved, draft, archived };
}

export type ReportViewer = {
  id?: string;
  role?: string | null;
  systemRole?: string | null;
  isDelegatedAdmin?: boolean | null;
  allowedModules?: unknown;
} | null | undefined;

/**
 * Mirror of the server's `isManagerOrAdmin` in routes/workReports.ts: a manager-class `systemRole` OR legacy
 * `role` (exact match on the shared MANAGER_ROLES list, no substring matching), a delegated admin, the
 * super admin, or an account that was explicitly granted the "reports" module.
 */
export function isReportManager(user: ReportViewer): boolean {
  if (!user) return false;
  if (isManagerOrAdminRole({ systemRole: user.systemRole, isDelegatedAdmin: user.isDelegatedAdmin })) return true;
  if (isManagerOrAdminRole({ role: user.role })) return true;
  if (isSuperAdminRole(user.systemRole) || isSuperAdminRole(user.role)) return true;
  return getExplicitUserModules(user.allowedModules).includes("reports");
}

/** The server lets a manager delete any report, an owner only their own Draft. */
export function canDeleteReport(
  report: { userId?: string | null; status?: unknown },
  viewerId: string | undefined,
  isManager: boolean,
): boolean {
  if (isManager) return true;
  return !!viewerId && report.userId === viewerId && normalizeReportStatus(report.status) === REPORT_STATUS.DRAFT;
}
