import { AlertTriangle, Check, CheckCircle2, Clock, Sparkles, Unlock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MARKABLE_UNDER_REVIEW_STATUSES, normalizeReportStatus, REPORT_STATUS } from "../report-status";
import type { WorkReport } from "../report-types";

export function ReportStatusBanners({
  report,
  isManager,
  isOwner,
  markingUnderReview,
  reviewingReopen,
  onMarkUnderReview,
  onReviewReopen,
  onRequestReopen,
}: {
  report: WorkReport;
  isManager: boolean;
  isOwner: boolean;
  markingUnderReview: boolean;
  reviewingReopen: boolean;
  onMarkUnderReview: () => void;
  onReviewReopen: (action: "approve" | "reject") => void;
  onRequestReopen: () => void;
}) {
  const status = normalizeReportStatus(report.status);
  const waitingForReview = MARKABLE_UNDER_REVIEW_STATUSES.includes(status as (typeof MARKABLE_UNDER_REVIEW_STATUSES)[number]);

  return (
    <>
      {waitingForReview && (
        <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-blue-300 text-xs md:text-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>
              This report has been {status === REPORT_STATUS.RESUBMITTED ? "resubmitted" : "submitted"} and is currently waiting for Manager review.
            </span>
          </div>
          {isManager && (
            <Button
              size="sm"
              onClick={onMarkUnderReview}
              disabled={markingUnderReview}
              className="bg-blue-600 text-white hover:bg-blue-700 h-8 text-xs shrink-0"
            >
              Mark Under Review
            </Button>
          )}
        </div>
      )}

      {status === REPORT_STATUS.UNDER_REVIEW && (
        <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-700 dark:text-purple-300 text-xs md:text-sm flex items-center gap-2 shadow-xs">
          <Sparkles className="h-5 w-5 text-purple-600 dark:text-purple-400 shrink-0" />
          <span>
            This report is actively <strong>Under Review</strong> by Management.
          </span>
        </div>
      )}

      {status === REPORT_STATUS.NEEDS_CHANGES && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300 text-xs md:text-sm space-y-1.5 shadow-xs">
          <p className="font-semibold flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5 shrink-0" /> Manager Requested Changes
          </p>
          <p className="text-xs md:text-sm pl-7 leading-relaxed">{report.managerFeedback || "Please review the feedback provided."}</p>
        </div>
      )}

      {status === REPORT_STATUS.APPROVED && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-xs md:text-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>This report has been formally approved by Management.</span>
          </div>
          {isOwner && !report.reopenRequested && (
            <Button
              size="sm"
              variant="outline"
              onClick={onRequestReopen}
              className="h-8 text-xs border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 shrink-0"
            >
              <Unlock className="h-3.5 w-3.5 mr-1.5" /> Request Reopening
            </Button>
          )}
        </div>
      )}

      {report.reopenRequested && isManager && !isOwner && (
        <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs md:text-sm space-y-3 shadow-xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>
              <strong>Reopen Requested by Employee:</strong> &quot;{report.reopenReason}&quot;
            </span>
          </div>
          <div className="flex gap-2 pl-7">
            <Button size="sm" onClick={() => onReviewReopen("approve")} disabled={reviewingReopen} className="bg-emerald-700 text-white hover:bg-emerald-800 h-8 text-xs">
              <Check className="h-3.5 w-3.5 mr-1" /> Approve Reopen (Unlock Report)
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onReviewReopen("reject")}
              disabled={reviewingReopen}
              className="h-8 text-xs text-destructive border-destructive/30 hover:bg-destructive/10"
            >
              <X className="h-3.5 w-3.5 mr-1" /> Reject Request
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
