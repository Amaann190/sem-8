import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Activity, Bot, History, Send, Settings2 } from "lucide-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";
import { filterLiveData } from "@/components/daily-ops/filter-live";
import { DailyOpsLiveTab } from "@/components/daily-ops/live-tab";
import { DailyOpsHistoryTab } from "@/components/daily-ops/history-tab";
import { DailyOpsSettingsTab } from "@/components/daily-ops/settings-tab";
import type {
  ClientMetric, DailyOpsSettings, DeliveryLog, EmployeeMetric, LiveData, NewRecipient, Recipient, ReportDetail, ReportSummary,
} from "@/components/daily-ops/types";

type Tab = "live" | "history" | "settings";

const EMPTY_RECIPIENT: NewRecipient = { name: "", roleLabel: "MANAGER", channel: "TELEGRAM", telegramChatId: "", whatsappPhone: "" };

interface ReportDetailResponse { report: ReportDetail; deliveryLogs?: DeliveryLog[] }

interface DeliveryResult { sent?: number; failed?: number }

/** Say what the delivery really did: "sent" only when something was. */
function announceDelivery(result: DeliveryResult | null | undefined, prefix: string) {
  const sent = result?.sent ?? 0;
  const failed = result?.failed ?? 0;
  if (failed > 0) {
    toast.error(`${prefix}${failed} of ${sent + failed} message(s) failed to send. See Delivery Attempt History.`);
  } else if (sent > 0) {
    toast.success(`${prefix}${sent} message(s) delivered`);
  } else {
    toast.warning(`${prefix}nothing was sent. Add an active recipient and switch on its channel under Bot, WhatsApp & Schedule.`);
  }
}

export default function DailyOpsPage() {
  const confirmAction = useConfirm();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("live");
  const [selectedReport, setSelectedReport] = useState<ReportDetail | null>(null);
  const [deliveryLogs, setDeliveryLogs] = useState<DeliveryLog[]>([]);
  const [busy, setBusy] = useState(false);

  // Only the date is sent to the server; the other filters narrow the loaded data (see filter-live.ts). The department
  // must match in full, so its text is applied after a short pause and the table does not empty on every key.
  const [dateFilter, setDateFilter] = useState(todayIST);
  const [departmentInput, setDepartmentInput] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDepartmentFilter(departmentInput.trim()), 400);
    return () => clearTimeout(t);
  }, [departmentInput]);

  const [newRecip, setNewRecip] = useState<NewRecipient>(EMPTY_RECIPIENT);
  const [testChatId, setTestChatId] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");

  const liveQuery = useQuery({
    queryKey: ["daily-ops", "live", dateFilter],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams();
      if (dateFilter) qs.set("reportingDate", dateFilter);
      return apiJson<LiveData>(`/api/daily-ops/live?${qs.toString()}`, { signal });
    },
  });
  const reportsQuery = useQuery({
    queryKey: ["daily-ops", "reports"],
    queryFn: ({ signal }) => apiJson<ReportSummary[]>("/api/daily-ops/reports?latestOnly=false", { signal }),
  });
  const settingsQuery = useQuery({
    queryKey: ["daily-ops", "settings"],
    queryFn: ({ signal }) => apiJson<DailyOpsSettings>("/api/daily-ops/settings", { signal }),
  });
  const recipientsQuery = useQuery({
    queryKey: ["daily-ops", "recipients"],
    queryFn: ({ signal }) => apiJson<Recipient[]>("/api/daily-ops/recipients", { signal }),
  });

  const liveData = liveQuery.data ?? null;
  const shownData = liveData && filterLiveData(liveData, { employeeId: employeeFilter, department: departmentFilter, clientId: clientFilter });
  const reports = Array.isArray(reportsQuery.data) ? reportsQuery.data : [];
  const recipients = Array.isArray(recipientsQuery.data) ? recipientsQuery.data : [];
  const loading = liveQuery.isLoading;
  const error = [liveQuery, reportsQuery, settingsQuery, recipientsQuery].find((q) => q.isError)?.error;

  // The employee and client pickers list everyone in the unfiltered data, and keep every option they have seen so a
  // chosen one does not disappear while another day loads.
  const seenEmployees = useRef(new Map<string, EmployeeMetric>());
  const seenClients = useRef(new Map<string, ClientMetric>());
  (liveData?.employeeMetrics ?? []).forEach((e) => seenEmployees.current.set(e.employeeId, e));
  (liveData?.clientMetrics ?? []).forEach((c) => seenClients.current.set(c.clientId, c));
  const employeeOptions = Array.from(seenEmployees.current.values());
  const clientOptions = Array.from(seenClients.current.values());

  const reloadAll = () => qc.invalidateQueries({ queryKey: ["daily-ops"] });

  /** Run one write: guarded against double clicks, server message on failure. */
  const act = async (fn: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err, failure));
    } finally {
      setBusy(false);
    }
  };

  const openReport = async (id: string) => {
    try {
      const detail = await apiJson<ReportDetailResponse>(`/api/daily-ops/reports/${encodeURIComponent(id)}`);
      setSelectedReport(detail.report);
      setDeliveryLogs(detail.deliveryLogs || []);
    } catch (err) {
      toast.error(errorMessage(err, "Could not open the snapshot"));
    }
  };

  /** `correctionDate` is the day of the snapshot being corrected; otherwise the date filter is used. */
  const handleGenerateSnapshot = (deliverNow: boolean, correctionDate?: string) =>
    act(async () => {
      const res = await apiJson<{ report?: { id?: string }; deliveryResult?: DeliveryResult | null }>("/api/daily-ops/reports/generate", {
        method: "POST",
        body: {
          reportingDate: correctionDate ?? dateFilter,
          deliverNow,
          correctionReason: correctionDate ? correctionReason.trim() : undefined,
        },
      });
      setCorrectionReason("");
      await reloadAll();
      if (deliverNow) announceDelivery(res?.deliveryResult, "Snapshot saved: ");
      else toast.success(correctionDate ? "Corrected snapshot saved" : "Snapshot saved");
      if (res?.report?.id) {
        await openReport(res.report.id);
        setTab("history");
      }
    }, "Failed to generate snapshot");

  const handleDeliverRetry = (reportId: string) =>
    act(async () => {
      const result = await apiJson<DeliveryResult>(`/api/daily-ops/reports/${encodeURIComponent(reportId)}/deliver`, { method: "POST", body: {} });
      announceDelivery(result, "");
      await openReport(reportId);
      await reloadAll();
    }, "Delivery failed");

  const handleAddRecipient = (e: React.FormEvent) => {
    e.preventDefault();
    if (newRecip.channel !== "WHATSAPP" && !newRecip.telegramChatId.trim() && newRecip.channel === "TELEGRAM") {
      toast.error("Enter the Telegram chat ID");
      return;
    }
    void act(async () => {
      await apiJson("/api/daily-ops/recipients", { method: "POST", body: newRecip });
      setNewRecip(EMPTY_RECIPIENT);
      toast.success("Recipient added");
      await reloadAll();
    }, "Failed to add recipient");
  };

  const handleRemoveRecipient = async (r: Recipient) => {
    if (!(await confirmAction({ title: `Remove ${r.name}?`, description: "This recipient will no longer receive daily reports.", confirmLabel: "Remove" }))) return;
    await act(async () => {
      await apiJson(`/api/daily-ops/recipients/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      toast.success("Recipient removed");
      await reloadAll();
    }, "Failed to remove recipient");
  };

  const handleTestTelegram = () => {
    if (!testChatId.trim()) {
      toast.error("Enter a Telegram chat ID to test");
      return;
    }
    void act(async () => {
      await apiJson("/api/daily-ops/test-telegram", { method: "POST", body: { chatId: testChatId.trim() } });
      toast.success("Test message sent via @AgencyBot!");
    }, "Telegram test failed");
  };

  const handleUpdateSettings = (patch: Record<string, boolean>) =>
    act(async () => {
      await apiJson("/api/daily-ops/settings", { method: "PATCH", body: patch });
      await reloadAll();
    }, "Failed to update settings");

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Activity className="h-6 w-6 text-primary" />
            Automated Daily Operations Reporting
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Zero-manual-input automated daily snapshot at 7:00 PM IST with immutable history &amp; Telegram / WhatsApp delivery.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => handleGenerateSnapshot(false)}
            disabled={busy}
            className="px-3 py-2 rounded-lg border text-sm font-medium hover:bg-accent flex items-center gap-1.5"
          >
            <History className="h-4 w-4" /> Save Snapshot
          </button>
          <button
            onClick={() => handleGenerateSnapshot(true)}
            disabled={busy}
            className="px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 flex items-center gap-1.5"
          >
            <Send className="h-4 w-4" /> Generate &amp; Send Now
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b pb-2">
        {[
          { id: "live", label: "Live Operations", icon: Activity },
          { id: "history", label: "Snapshots & Delivery History", icon: History },
          { id: "settings", label: "Bot, WhatsApp & Schedule", icon: Settings2 },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id as Tab)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-colors ${
                tab === t.id ? "bg-primary text-primary-foreground" : "hover:bg-accent text-muted-foreground"
              }`}
            >
              <Icon className="h-4 w-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error ? (
        <div className="p-4 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-sm">
          {errorMessage(error, "Failed to load Daily Operations Reporting")}
        </div>
      ) : null}

      {tab === "live" && (
        <div className="space-y-6">
          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-card p-4 rounded-xl border">
            <div>
              <label htmlFor="daily-ops-date" className="text-xs text-muted-foreground block mb-1">Reporting Date (IST)</label>
              <input id="daily-ops-date"
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              />
            </div>
            <div>
              <label htmlFor="daily-ops-department" className="text-xs text-muted-foreground block mb-1">Department</label>
              <input id="daily-ops-department"
                type="text"
                placeholder="Filter department..."
                value={departmentInput}
                onChange={(e) => setDepartmentInput(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              />
            </div>
            <div>
              <label htmlFor="daily-ops-employee" className="text-xs text-muted-foreground block mb-1">Employee</label>
              <select id="daily-ops-employee"
                value={employeeFilter}
                onChange={(e) => setEmployeeFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              >
                <option value="">All Employees</option>
                {employeeOptions.map((e) => (
                  <option key={e.employeeId} value={e.employeeId}>
                    {e.employeeName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="daily-ops-client" className="text-xs text-muted-foreground block mb-1">Client</label>
              <select id="daily-ops-client"
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              >
                <option value="">All Clients</option>
                {clientOptions.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.clientName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <DailyOpsLiveTab liveData={shownData} loading={loading} />
        </div>
      )}

      {tab === "history" && (
        <DailyOpsHistoryTab
          reports={reports}
          selectedReport={selectedReport}
          deliveryLogs={deliveryLogs}
          correctionReason={correctionReason}
          busy={busy}
          onCorrectionReason={setCorrectionReason}
          onSelect={openReport}
          onCorrection={() => { if (selectedReport) void handleGenerateSnapshot(false, selectedReport.reportingDate); }}
          onRetry={handleDeliverRetry}
        />
      )}

      {tab === "settings" && (
        <DailyOpsSettingsTab
          settingsData={settingsQuery.data ?? null}
          recipients={recipients}
          newRecip={newRecip}
          testChatId={testChatId}
          busy={busy}
          onNewRecip={setNewRecip}
          onTestChatId={setTestChatId}
          onUpdateSettings={handleUpdateSettings}
          onTestTelegram={handleTestTelegram}
          onAddRecipient={handleAddRecipient}
          onRemoveRecipient={handleRemoveRecipient}
        />
      )}
    </div>
  );
}
