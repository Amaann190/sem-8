import { Badge } from "@/components/ui/badge";
import { normalizeReportStatus, REPORT_STATUS } from "../report-status";

const STYLES: Record<string, string> = {
  [REPORT_STATUS.APPROVED]: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  [REPORT_STATUS.SUBMITTED]: "bg-blue-500/10 text-blue-600 border-blue-500/20",
  [REPORT_STATUS.RESUBMITTED]: "bg-indigo-500/10 text-indigo-600 border-indigo-500/20",
  [REPORT_STATUS.UNDER_REVIEW]: "bg-purple-500/10 text-purple-600 border-purple-500/20",
  [REPORT_STATUS.NEEDS_CHANGES]: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20",
  [REPORT_STATUS.ARCHIVED]: "bg-slate-500/10 text-slate-600 border-slate-500/20",
  [REPORT_STATUS.DRAFT]: "bg-gray-500/10 text-gray-600 border-gray-500/20",
};

export function ReportStatusBadge({ status, size = "sm" }: { status: string; size?: "sm" | "lg" }) {
  const canonical = normalizeReportStatus(status) || REPORT_STATUS.DRAFT;
  const pad = size === "lg" ? "px-3 py-1" : "px-2.5 py-0.5 text-xs";
  return <Badge className={`${STYLES[canonical]} font-semibold ${pad}`}>{canonical}</Badge>;
}
