import { Download, RefreshCw } from "lucide-react";
import { downloadAuthenticatedFile } from "@/lib/secure-open";
import { fmtIST, type DeliveryLog, type ReportDetail, type ReportSummary } from "./types";

export interface DailyOpsHistoryTabProps {
  reports: ReportSummary[];
  selectedReport: ReportDetail | null;
  deliveryLogs: DeliveryLog[];
  correctionReason: string;
  busy: boolean;
  onCorrectionReason: (v: string) => void;
  onSelect: (id: string) => void;
  onCorrection: () => void;
  onRetry: (id: string) => void;
}

export function DailyOpsHistoryTab({
  reports, selectedReport, deliveryLogs, correctionReason, busy, onCorrectionReason, onSelect, onCorrection, onRetry,
}: DailyOpsHistoryTabProps) {
  return (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-card rounded-xl border p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm">Immutable Daily Snapshots</h2>
          </div>
          <div className="space-y-2 max-h-[540px] overflow-y-auto">
            {reports.map((r) => (
              <button
                key={r.id}
                onClick={() => onSelect(r.id)}
                className={`w-full text-left p-3 rounded-lg border transition-colors ${
                  selectedReport?.id === r.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"
                }`}
              >
                <div className="flex items-center justify-between text-sm font-medium">
                  <span>
                    {r.reportingDate} (v{r.version})
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded bg-muted">{r.deliveryStatus}</span>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {r.triggerType} • {fmtIST(r.generatedAt)}
                </div>
              </button>
            ))}
          </div>
          <div className="pt-3 border-t space-y-2">
            <p className="text-xs text-muted-foreground">To correct a day: select its snapshot and give a reason.</p>
            <input aria-label="Correction reason"
              type="text"
              placeholder="Correction reason..."
              value={correctionReason}
              onChange={(e) => onCorrectionReason(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border bg-background text-xs"
            />
            <button
              onClick={onCorrection}
              disabled={busy || !selectedReport || !correctionReason.trim()}
              className="w-full py-1.5 rounded-lg border text-xs font-medium hover:bg-accent disabled:opacity-50"
            >
              {selectedReport ? `Correct ${selectedReport.reportingDate} (new version)` : "Create Corrected Version"}
            </button>
          </div>
        </div>

        <div className="lg:col-span-2 bg-card rounded-xl border p-4 space-y-4">
          {!selectedReport ? (
            <p className="text-sm text-muted-foreground">Select a snapshot to inspect its immutable report and delivery logs.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div>
                  <h3 className="font-semibold">
                    Snapshot {selectedReport.reportingDate} — v{selectedReport.version}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Cutoff: {fmtIST(selectedReport.cutoffTimestamp)} ({selectedReport.timezone})
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadAuthenticatedFile(
                        `/api/daily-ops/reports/${encodeURIComponent(selectedReport.id)}/export?format=csv`,
                        `daily-ops-${selectedReport.reportingDate}.csv`,
                      )
                    }
                    className="px-2.5 py-1.5 rounded-lg border text-xs font-medium hover:bg-accent flex items-center gap-1"
                  >
                    <Download className="h-3.5 w-3.5" /> CSV
                  </button>
                  <button
                    onClick={() => onRetry(selectedReport.id)}
                    disabled={busy}
                    className="px-2.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium flex items-center gap-1"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Deliver / Retry Failed
                  </button>
                </div>
              </div>
              <pre className="p-3 rounded-lg bg-muted/50 text-xs whitespace-pre-wrap font-mono max-h-72 overflow-y-auto">
                {selectedReport.consolidatedText}
              </pre>
              <div>
                <h4 className="font-semibold text-xs uppercase text-muted-foreground mb-2">Delivery Attempt History</h4>
                {deliveryLogs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No delivery attempts recorded yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {deliveryLogs.map((l) => (
                      <div key={l.id} className="flex items-center justify-between text-xs p-2 rounded border">
                        <span>
                          {l.recipientName} ({l.channel} • {l.messageType})
                        </span>
                        <span className={l.status === "SENT" ? "text-emerald-700 dark:text-emerald-400 font-semibold" : "text-destructive font-semibold"}>
                          {l.status} (Attempts: {l.attemptCount}) {l.errorMessage ? `— ${l.errorMessage}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
  );
}
