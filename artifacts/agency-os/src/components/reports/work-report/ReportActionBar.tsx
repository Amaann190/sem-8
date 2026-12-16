import { Archive, ArrowLeft, CheckCircle2, MessageSquare, Printer, RefreshCw, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canReviewReport, isOwnerEditable, normalizeReportStatus, REPORT_STATUS } from "../report-status";

export function ReportActionBar({
  status: rawStatus,
  isOwner,
  isManager,
  isEditable,
  pending,
  onClose,
  onDelete,
  onRestore,
  onArchive,
  onDownload,
  onRequestChanges,
  onApprove,
  onSave,
  onSubmit,
}: {
  status: string;
  isOwner: boolean;
  isManager: boolean;
  isEditable: boolean;
  pending: { delete: boolean; approve: boolean; save: boolean; submit: boolean };
  onClose: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onArchive: () => void;
  onDownload: () => void;
  onRequestChanges: () => void;
  onApprove: () => void;
  onSave: () => void;
  onSubmit: () => void;
}) {
  const status = normalizeReportStatus(rawStatus);
  // Only a Draft can be deleted from the editor: the server refuses anything else for owners, and a
  // manager should go through the list's Delete for submitted or approved reports.
  const canDeleteDraft = status === REPORT_STATUS.DRAFT && (isOwner || isManager);
  const canSubmit = isEditable && isOwnerEditable(status);

  return (
    <div className="sticky bottom-0 z-30 bg-card/95 backdrop-blur border-t border-border p-4 shadow-2xl flex flex-col sm:flex-row justify-between items-center gap-3 w-full rounded-xl">
      <div className="flex items-center gap-2 w-full sm:w-auto">
        <Button variant="outline" size="sm" onClick={onClose} className="text-xs">
          <ArrowLeft className="h-3.5 w-3.5 mr-1" /> Close / Back
        </Button>

        {canDeleteDraft && (
          <Button variant="destructive" size="sm" onClick={onDelete} disabled={pending.delete} className="text-xs">
            <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete Draft
          </Button>
        )}

        {status === REPORT_STATUS.ARCHIVED && (
          <Button variant="outline" size="sm" onClick={onRestore} className="text-xs">
            <RefreshCw className="h-3.5 w-3.5 mr-1" /> Restore to Workspace
          </Button>
        )}

        {status !== REPORT_STATUS.ARCHIVED && isOwner && status === REPORT_STATUS.APPROVED && (
          <Button variant="outline" size="sm" onClick={onArchive} className="text-xs">
            <Archive className="h-3.5 w-3.5 mr-1" /> Archive Report
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
        <Button
          variant="outline"
          size="sm"
          onClick={onDownload}
          title="Download PDF"
          className="text-xs bg-purple-600/10 hover:bg-purple-600/20 text-purple-700 dark:text-purple-300 border-purple-500/30 font-semibold"
        >
          <Printer className="h-3.5 w-3.5 mr-1.5 text-purple-600 dark:text-purple-400" /> Download PDF
        </Button>

        {canReviewReport(status, isManager, isOwner) && (
          <>
            <Button variant="outline" size="sm" onClick={onRequestChanges} className="text-xs text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10">
              <MessageSquare className="h-3.5 w-3.5 mr-1" /> Request Changes
            </Button>

            <Button size="sm" onClick={onApprove} disabled={pending.approve} className="bg-emerald-700 text-white hover:bg-emerald-800 text-xs font-semibold">
              <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Approve Report
            </Button>
          </>
        )}

        {isEditable && (
          <Button variant="outline" size="sm" onClick={onSave} disabled={pending.save} className="text-xs font-medium">
            Save Draft
          </Button>
        )}
        {canSubmit && (
          <Button size="sm" onClick={onSubmit} disabled={pending.submit} className="bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold shadow-sm">
            <Send className="h-3.5 w-3.5 mr-1.5" />
            {status === REPORT_STATUS.NEEDS_CHANGES ? "Resubmit Report" : "Submit Report"}
          </Button>
        )}
      </div>
    </div>
  );
}
