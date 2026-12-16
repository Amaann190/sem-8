import { useMemo, useState } from "react";
import { FileCheck2, FileText, Plus, RefreshCw } from "lucide-react";
import { useAuth } from "@/App";
import { useConfirm } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import type { AppUser } from "@/lib/app-user";
import { errorMessage } from "@/lib/api-fetch";
import { computePeriodRange, reportTitleFor } from "./report-period";
import { countReportsByStatus, isPendingReview, isReportManager, normalizeReportStatus, REPORT_STATUS } from "./report-status";
import type { WorkReport } from "./report-types";
import { useCreateReportDraft, useDeleteReport, useWorkReport, useWorkReports } from "./use-work-reports";
import { downloadWorkReportPdf } from "./work-report/download-pdf";
import { ReportCard } from "./work-report/ReportCard";
import { ReportEditorView } from "./work-report/ReportEditorView";
import { ReportFilterPanel } from "./work-report/ReportFilterPanel";
import { ReportMetricsRow } from "./work-report/ReportMetricsRow";

function matchesTab(report: WorkReport, tab: string, userId?: string): boolean {
  const status = normalizeReportStatus(report.status);
  if (tab === "my") return report.userId === userId;
  if (tab === "pending") return isPendingReview(status);
  if (tab === "changes") return status === REPORT_STATUS.NEEDS_CHANGES;
  if (tab === "approved") return status === REPORT_STATUS.APPROVED;
  if (tab === "archived") return status === REPORT_STATUS.ARCHIVED;
  return status !== REPORT_STATUS.ARCHIVED;
}

export function WorkReportManager() {
  const confirmAction = useConfirm();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  const { data: reports = [], isLoading, isError, error, refetch } = useWorkReports();
  const { data: selectedReport } = useWorkReport(selectedReportId);
  const createDraft = useCreateReportDraft((report) => setSelectedReportId(report.id));
  const deleteReport = useDeleteReport();

  // Same rule as the server (routes/workReports.ts isManagerOrAdmin), including the "reports" module grant.
  const isManager = isReportManager(user as AppUser | null);
  const counts = useMemo(() => countReportsByStatus(reports), [reports]);

  const filteredReports = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return reports.filter((r) => {
      const matchesSearch =
        (r.title ?? "").toLowerCase().includes(q) ||
        (r.employeeName ?? "").toLowerCase().includes(q) ||
        (r.clientHandled ?? "").toLowerCase().includes(q);
      return matchesSearch && matchesTab(r, activeTab, user?.id);
    });
  }, [reports, searchQuery, activeTab, user?.id]);

  const handleCreate = () => {
    // A new report covers the period it is titled for (current IST month), not a single day.
    const range = computePeriodRange("Monthly");
    createDraft.mutate({
      title: reportTitleFor("Monthly", range.startDate),
      period: "Monthly",
      startDate: range.startDate,
      endDate: range.endDate,
      employeeName: user?.name,
      employeeDesignation: (user as AppUser | null)?.role || user?.systemRole || "Team Member",
    });
  };

  const handleDelete = async (report: WorkReport) => {
    if (await confirmAction({ title: "Delete this work report?", description: "The work report will be removed.", confirmLabel: "Delete" })) {
      deleteReport.mutate(report.id);
    }
  };

  // A report is selected: full-page editor / viewer.
  if (selectedReportId) {
    const currentReport = selectedReport || reports.find((r) => r.id === selectedReportId);
    if (!currentReport) {
      return (
        <div className="p-12 text-center text-muted-foreground space-y-4 max-w-md mx-auto">
          <RefreshCw className="h-8 w-8 mx-auto animate-spin text-primary opacity-60" />
          <p className="text-sm font-medium">Loading work report…</p>
          <Button variant="outline" size="sm" onClick={() => setSelectedReportId(null)} className="text-xs">
            Cancel & Return
          </Button>
        </div>
      );
    }
    return (
      <div className="p-4 md:p-6 w-full max-w-none">
        <ReportEditorView
          onClose={() => setSelectedReportId(null)}
          reportId={selectedReportId}
          report={currentReport}
          isManagerOrAdmin={isManager}
          currentUserId={user?.id}
        />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 lg:p-8 space-y-6 w-full max-w-none">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border/80 pb-5">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground flex items-center gap-3">
            <FileCheck2 className="h-8 w-8 text-primary" />
            Employee Work Reports
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Track monthly project entries, manager reviews, version history, and approval workflows.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <Button
            onClick={handleCreate}
            disabled={createDraft.isPending}
            className="bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm font-semibold px-5"
          >
            <Plus className="h-4 w-4 mr-2" /> Create Work Report
          </Button>
        </div>
      </div>

      <ReportMetricsRow counts={counts} />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-0 w-full">
        <div className="flex flex-col md:flex-row gap-6 items-start w-full">
          <ReportFilterPanel
            activeTab={activeTab}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            pendingCount={counts.pendingReview}
            needsChangesCount={counts.needsChanges}
          />

          <div className="flex-1 w-full min-w-0">
            <TabsContent value={activeTab} className="mt-0 space-y-4">
              {isLoading ? (
                <div className="flex items-center justify-center py-16 text-muted-foreground">
                  <RefreshCw className="h-6 w-6 animate-spin mr-2" /> Loading work reports...
                </div>
              ) : isError ? (
                <div className="text-center py-16 border border-destructive/30 rounded-xl bg-destructive/5 space-y-3">
                  <p className="text-base font-semibold text-foreground">Could not load work reports</p>
                  <p className="text-xs text-muted-foreground">{errorMessage(error, "Please try again.")}</p>
                  <Button variant="outline" size="sm" onClick={() => refetch()} className="text-xs">
                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
                  </Button>
                </div>
              ) : filteredReports.length === 0 ? (
                <div className="text-center py-16 border rounded-xl bg-card/30">
                  <FileText className="h-12 w-12 text-muted-foreground/40 mx-auto mb-3" />
                  <p className="text-base font-semibold text-foreground">No reports found</p>
                  <p className="text-xs text-muted-foreground mt-1">There are no reports matching your active filter criteria.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 w-full">
                  {filteredReports.map((report) => (
                    <ReportCard
                      key={report.id}
                      report={report}
                      currentUserId={user?.id}
                      isManager={isManager}
                      deleting={deleteReport.isPending}
                      onOpen={setSelectedReportId}
                      onDownload={(r) => downloadWorkReportPdf(r.id, r.title)}
                      onDelete={handleDelete}
                    />
                  ))}
                </div>
              )}
            </TabsContent>
          </div>
        </div>
      </Tabs>
    </div>
  );
}
