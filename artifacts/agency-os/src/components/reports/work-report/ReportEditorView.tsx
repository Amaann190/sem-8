import { useState } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/common/confirm-dialog";
import { toPayload } from "../report-form";
import { validateDateRange } from "../report-period";
import { isOwnerEditable } from "../report-status";
import type { WorkReport } from "../report-types";
import { useDeleteReport, useReportActions, useSystemProjects } from "../use-work-reports";
import { downloadWorkReportPdf } from "./download-pdf";
import { ProjectEntriesCard } from "./ProjectEntriesCard";
import { ReportActionBar } from "./ReportActionBar";
import { AuditTrailDialog, ReopenRequestDialog, RequestChangesDialog, VersionHistoryDialog } from "./ReportDialogs";
import { ReportDetailsCard } from "./ReportDetailsCard";
import { ReportEditorHeader } from "./ReportEditorHeader";
import { ReportStatusBanners } from "./ReportStatusBanners";
import { ReportHoursSummary, ReportNarrativeCards } from "./ReportSummaryCards";
import { useReportAutoFill, useReportForm } from "./use-report-form";

/** Full-page editor / viewer for one work report. */
export function ReportEditorView({
  onClose,
  reportId,
  report,
  isManagerOrAdmin,
  currentUserId,
}: {
  onClose: () => void;
  reportId: string;
  report: WorkReport;
  isManagerOrAdmin: boolean;
  currentUserId?: string;
}) {
  const confirmAction = useConfirm();
  const { data: systemProjects = [] } = useSystemProjects();
  const { formData, setField, setPeriod, addProject, removeProject, updateProject, setFormData } = useReportForm(report);
  const { autoFill, isAutoFilling } = useReportAutoFill(formData, setFormData);

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAuditOpen, setIsAuditOpen] = useState(false);
  const [isReopenOpen, setIsReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [isRequestChangesOpen, setIsRequestChangesOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [projectComments, setProjectComments] = useState<Record<string, string>>({});

  const actions = useReportActions(reportId, {
    onChangesRequested: () => {
      setIsRequestChangesOpen(false);
      setFeedback("");
      setProjectComments({});
    },
    onReopenRequested: () => {
      setIsReopenOpen(false);
      setReopenReason("");
    },
  });
  const deleteDraft = useDeleteReport(onClose);

  const isOwner = report.userId === currentUserId;
  const isEditable = isManagerOrAdmin || (isOwner && isOwnerEditable(report.status));

  /** Validated payload, or null after telling the user what is wrong. */
  const payloadOrWarn = () => {
    const problem = validateDateRange(formData.startDate, formData.endDate);
    if (problem) {
      toast.error(problem);
      return null;
    }
    return toPayload(formData);
  };

  const handleSave = () => {
    const payload = payloadOrWarn();
    if (payload) actions.saveDraft.mutate(payload);
  };

  const handleSubmit = () => {
    const payload = payloadOrWarn();
    if (payload) actions.submit.mutate(payload);
  };

  const handleDelete = async () => {
    if (await confirmAction({ title: "Delete this draft report?", description: "The draft will be removed. This cannot be undone.", confirmLabel: "Delete Draft" })) {
      deleteDraft.mutate(reportId);
    }
  };

  const handleRequestChanges = () => {
    actions.requestChanges.mutate({
      managerFeedback: feedback,
      projectComments: Object.entries(projectComments).map(([projectId, comment]) => ({ projectId, comment })),
    });
  };

  return (
    <div className="w-full space-y-6 pb-20">
      <ReportEditorHeader
        report={report}
        onClose={onClose}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenAudit={() => setIsAuditOpen(true)}
        onDownload={() => downloadWorkReportPdf(reportId, report.title)}
      />

      <ReportStatusBanners
        report={report}
        isManager={isManagerOrAdmin}
        markingUnderReview={actions.markUnderReview.isPending}
        reviewingReopen={actions.reviewReopen.isPending}
        onMarkUnderReview={() => actions.markUnderReview.mutate()}
        onReviewReopen={(action) => actions.reviewReopen.mutate(action)}
        onRequestReopen={() => setIsReopenOpen(true)}
      />

      <ReportDetailsCard form={formData} disabled={!isEditable} onField={setField} onPeriodChange={setPeriod} />

      <ProjectEntriesCard
        projects={formData.projects}
        isEditable={isEditable}
        systemProjects={systemProjects}
        isAutoFilling={isAutoFilling}
        onAutoFill={autoFill}
        onAdd={addProject}
        onUpdate={updateProject}
        onRemove={removeProject}
      />

      <ReportHoursSummary projects={formData.projects} />
      <ReportNarrativeCards form={formData} disabled={!isEditable} onField={setField} />

      <ReportActionBar
        status={report.status}
        isOwner={isOwner}
        isManager={isManagerOrAdmin}
        isEditable={isEditable}
        pending={{
          delete: deleteDraft.isPending,
          approve: actions.approve.isPending,
          save: actions.saveDraft.isPending,
          submit: actions.submit.isPending,
        }}
        onClose={onClose}
        onDelete={handleDelete}
        onRestore={() => actions.toggleArchive.mutate("restore")}
        onArchive={() => actions.toggleArchive.mutate("archive")}
        onDownload={() => downloadWorkReportPdf(reportId, report.title)}
        onRequestChanges={() => setIsRequestChangesOpen(true)}
        onApprove={() => actions.approve.mutate()}
        onSave={handleSave}
        onSubmit={handleSubmit}
      />

      <VersionHistoryDialog open={isHistoryOpen} onOpenChange={setIsHistoryOpen} versions={report.versions} />
      <AuditTrailDialog open={isAuditOpen} onOpenChange={setIsAuditOpen} logs={report.auditLogs} />
      <ReopenRequestDialog
        open={isReopenOpen}
        onOpenChange={setIsReopenOpen}
        reason={reopenReason}
        onReasonChange={setReopenReason}
        submitting={actions.requestReopen.isPending}
        onSubmit={() => actions.requestReopen.mutate(reopenReason)}
      />
      <RequestChangesDialog
        open={isRequestChangesOpen}
        onOpenChange={setIsRequestChangesOpen}
        projects={formData.projects}
        feedback={feedback}
        onFeedbackChange={setFeedback}
        projectComments={projectComments}
        onProjectCommentChange={(id, value) => setProjectComments((prev) => ({ ...prev, [id]: value }))}
        submitting={actions.requestChanges.isPending}
        onSubmit={handleRequestChanges}
      />
    </div>
  );
}
