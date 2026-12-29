import { Badge } from "@/components/ui/badge";
import { normalizeReportStatus, REPORT_STATUS } from "../report-status";

const STYLES: Record<string, string> = {
  [REPORT_STATUS.APPROVED]: "bg-success/10 text-success border-success/20",
  [REPORT_STATUS.SUBMITTED]: "bg-info/10 text-info border-info/20",
  [REPORT_STATUS.RESUBMITTED]: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20",
  [REPORT_STATUS.UNDER_REVIEW]: "bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20",
  [REPORT_STATUS.NEEDS_CHANGES]: "bg-warning/10 text-warning border-warning/20",
  [REPORT_STATUS.ARCHIVED]: "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20",
  [REPORT_STATUS.DRAFT]: "bg-gray-500/10 text-gray-600 dark:text-gray-400 border-gray-500/20",
};

export function ReportStatusBadge({ status, size = "sm" }: { status: string; size?: "sm" | "lg" }) {
  const canonical = normalizeReportStatus(status) || REPORT_STATUS.DRAFT;
  const pad = size === "lg" ? "px-3 py-1" : "px-2.5 py-0.5 text-xs";
  return <Badge className={`${STYLES[canonical]} font-semibold ${pad}`}>{canonical}</Badge>;
}
