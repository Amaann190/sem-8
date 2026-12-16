import { AlertTriangle, Download, Edit3, Eye, MessageSquare, Trash2, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { canDeleteReport, isOwnerEditable, REPORT_STATUS } from "../report-status";
import type { WorkReport } from "../report-types";
import { ReportStatusBadge } from "./ReportStatusBadge";

export function ReportCard({
  report,
  currentUserId,
  isManager,
  deleting,
  onOpen,
  onDownload,
  onDelete,
}: {
  report: WorkReport;
  currentUserId?: string;
  isManager: boolean;
  deleting: boolean;
  onOpen: (id: string) => void;
  onDownload: (report: WorkReport) => void;
  onDelete: (report: WorkReport) => void;
}) {
  const isOwner = report.userId === currentUserId;
  const canEdit = isOwnerEditable(report.status) && (isOwner || isManager);
  const projectCount = Array.isArray(report.projects) ? report.projects.length : 0;

  return (
    <Card className="w-full border border-border/80 bg-card hover:border-primary/40 hover:shadow-md transition-all rounded-xl p-5 md:p-6 flex flex-col justify-between min-h-[280px] space-y-4">
      <div className="space-y-3.5">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-border/60">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-foreground tracking-tight line-clamp-1">{report.title}</h3>
            <p className="text-xs text-muted-foreground flex items-center gap-1.5">
              <UserCheck className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-semibold text-foreground">{report.employeeName || "Team Member"}</span>
              <span>•</span>
              <span>{report.employeeDesignation || "Employee"}</span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <ReportStatusBadge status={report.status} />
            <Badge variant="outline" className="font-mono text-xs px-2 py-0.5 border-border">
              v{report.currentVersion}
            </Badge>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-muted/30 p-3.5 rounded-xl border border-border/60 text-xs">
          <div>
            <span className="text-muted-foreground block text-xs uppercase tracking-wider font-bold">Reporting Period</span>
            <span className="font-semibold text-foreground text-xs block mt-0.5">{report.period || "Monthly"}</span>
          </div>
          <div>
            <span className="text-muted-foreground block text-xs uppercase tracking-wider font-bold">Projects Logged</span>
            <span className="font-semibold text-foreground text-xs block mt-0.5">{projectCount} projects</span>
          </div>
          <div>
            <span className="text-muted-foreground block text-xs uppercase tracking-wider font-bold">Clients Handled</span>
            <span className="font-semibold text-foreground text-xs block mt-0.5 truncate">{report.clientHandled || "N/A"}</span>
          </div>
        </div>

        {report.reopenRequested && (
          <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 font-medium text-xs flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
            <span className="truncate">Reopen requested: &quot;{report.reopenReason}&quot;</span>
          </div>
        )}

        {report.status === REPORT_STATUS.NEEDS_CHANGES && report.managerFeedback && (
          <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 text-xs flex items-start gap-2">
            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400 mt-0.5" />
            <div className="line-clamp-2">
              <strong className="font-semibold">Manager Feedback:</strong> {report.managerFeedback}
            </div>
          </div>
        )}
      </div>

      <div className="pt-3 flex items-center justify-between gap-2 border-t border-border/40 mt-auto">
        <div className="flex items-center gap-2 flex-wrap">
          <Button onClick={() => onOpen(report.id)} size="sm" className="bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold px-3.5 h-8 gap-1.5">
            {canEdit ? (
              <>
                <Edit3 className="h-3.5 w-3.5" /> Edit Report
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" /> View Report
              </>
            )}
          </Button>
          <Button variant="outline" size="sm" onClick={() => onDownload(report)} className="text-xs font-medium px-3.5 h-8 gap-1.5 border-border hover:bg-muted">
            <Download className="h-3.5 w-3.5 text-primary" /> Download PDF
          </Button>
        </div>

        {canDeleteReport(report, currentUserId, isManager) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onDelete(report)}
            disabled={deleting}
            className="text-xs text-destructive hover:bg-destructive/10 hover:text-destructive h-8 px-2.5 gap-1.5 ml-auto"
          >
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </Button>
        )}
      </div>
    </Card>
  );
}
