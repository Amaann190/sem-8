import { ArrowLeft, Calendar, History, Layers, Mail, Printer, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WorkReport } from "../report-types";
import { ReportStatusBadge } from "./ReportStatusBadge";

export function ReportEditorHeader({
  report,
  onClose,
  onOpenHistory,
  onOpenAudit,
  onDownload,
}: {
  report: WorkReport;
  onClose: () => void;
  onOpenHistory: () => void;
  onOpenAudit: () => void;
  onDownload: () => void;
}) {
  return (
    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b pb-5">
      <div className="space-y-2">
        <Button variant="ghost" size="sm" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground pl-0 hover:bg-transparent">
          <ArrowLeft className="h-4 w-4 mr-1.5" /> Back to Work Reports
        </Button>

        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight text-foreground">{report.title || "Work Report"}</h1>
          <ReportStatusBadge status={report.status} size="lg" />
          <Badge variant="outline" className="text-xs font-mono">v{report.currentVersion || 1}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <User className="h-3.5 w-3.5 text-primary" />
            <strong>{report.employeeName || "Team Member"}</strong> ({report.employeeDesignation || "Team Member"})
          </span>
          <span>•</span>
          <span className="flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5" />
            Period: <strong className="text-foreground">{report.period || "Monthly"}</strong>
          </span>
          {report.userEmail && (
            <>
              <span>•</span>
              <span className="flex items-center gap-1">
                <Mail className="h-3.5 w-3.5" />
                {report.userEmail}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onOpenHistory} className="text-xs">
          <History className="h-3.5 w-3.5 mr-1.5" /> Versions ({report.versions?.length || 1})
        </Button>
        <Button variant="outline" size="sm" onClick={onOpenAudit} className="text-xs">
          <Layers className="h-3.5 w-3.5 mr-1.5" /> Audit Trail
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={onDownload}
          title="Download PDF"
          className="text-xs bg-purple-600/10 hover:bg-purple-600/20 text-purple-700 dark:text-purple-300 border-purple-500/30 font-semibold"
        >
          <Printer className="h-3.5 w-3.5 mr-1.5 text-purple-600 dark:text-purple-400" /> Download PDF
        </Button>
      </div>
    </div>
  );
}
