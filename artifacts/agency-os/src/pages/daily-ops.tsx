import { downloadAuthenticatedFile } from "@/lib/secure-open";
import { useConfirm } from "@/components/common/confirm-dialog";
import { toast } from "sonner";
import { getAuthToken } from "@/lib/auth-session";
import React, { useEffect, useState } from "react";
import { useLocation } from "wouter";

function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

const api = {
  async get(path: string) {
    const res = await fetch(`/api${path}`, { headers: getAuthHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    return data;
  },
  async post(path: string, body: any) {
    const res = await fetch(`/api${path}`, {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    return data;
  },
  async patch(path: string, body: any) {
    const res = await fetch(`/api${path}`, {
      method: "PATCH",
      headers: getAuthHeaders(),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    return data;
  },
  async delete(path: string) {
    const res = await fetch(`/api${path}`, {
      method: "DELETE",
      headers: getAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    return data;
  },
};
import {
  Activity,
  AlertTriangle,
  Bot,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  History,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react";

export default function DailyOpsPage() {
  const confirmAction = useConfirm();
  const [, setLocation] = useLocation();
  const [tab, setTab] = useState<"live" | "history" | "settings">("live");
  const [liveData, setLiveData] = useState<any>(null);
  const [reports, setReports] = useState<any[]>([]);
  const [selectedReport, setSelectedReport] = useState<any>(null);
  const [deliveryLogs, setDeliveryLogs] = useState<any[]>([]);
  const [settingsData, setSettingsData] = useState<any>(null);
  const [recipients, setRecipients] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Filters
  const [dateFilter, setDateFilter] = useState(() =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())
  );
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");

  // Recipient form
  const [newRecip, setNewRecip] = useState({
    name: "",
    roleLabel: "MANAGER",
    channel: "TELEGRAM",
    telegramChatId: "",
    whatsappPhone: "",
  });
  const [testChatId, setTestChatId] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (dateFilter) qs.set("reportingDate", dateFilter);
      if (departmentFilter) qs.set("department", departmentFilter);
      if (employeeFilter) qs.set("employeeId", employeeFilter);
      if (clientFilter) qs.set("clientId", clientFilter);

      const [live, hist, cfg, recips] = await Promise.all([
        api.get(`/daily-ops/live?${qs.toString()}`),
        api.get("/daily-ops/reports?latestOnly=false"),
        api.get("/daily-ops/settings"),
        api.get("/daily-ops/recipients"),
      ]);
      setLiveData(live);
      setReports(Array.isArray(hist) ? hist : []);
      setSettingsData(cfg);
      setRecipients(Array.isArray(recips) ? recips : []);
    } catch (e: any) {
      setError(e?.message || "Failed to load Daily Operations Reporting");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [dateFilter, departmentFilter, employeeFilter, clientFilter]);

  const handleGenerateSnapshot = async (deliverNow: boolean, isCorrection = false) => {
    setBusy(true);
    try {
      const res = await api.post("/daily-ops/reports/generate", {
        reportingDate: dateFilter,
        deliverNow,
        correctionReason: isCorrection ? correctionReason || "Management correction" : undefined,
      });
      setCorrectionReason("");
      await loadAll();
      if (res?.report?.id) {
        const detail = await api.get(`/daily-ops/reports/${res.report.id}`);
        setSelectedReport(detail.report);
        setDeliveryLogs(detail.deliveryLogs || []);
        setTab("history");
      }
    } catch (e: any) {
      toast.error(e?.message || "Failed to generate snapshot");
    } finally {
      setBusy(false);
    }
  };

  const handleDeliverRetry = async (reportId: string) => {
    setBusy(true);
    try {
      await api.post(`/daily-ops/reports/${reportId}/deliver`, {});
      const detail = await api.get(`/daily-ops/reports/${reportId}`);
      setSelectedReport(detail.report);
      setDeliveryLogs(detail.deliveryLogs || []);
      await loadAll();
    } catch (e: any) {
      toast.error(e?.message || "Delivery failed");
    } finally {
      setBusy(false);
    }
  };

  const handleAddRecipient = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("/daily-ops/recipients", newRecip);
      setNewRecip({ name: "", roleLabel: "MANAGER", channel: "TELEGRAM", telegramChatId: "", whatsappPhone: "" });
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || "Failed to add recipient");
    } finally {
      setBusy(false);
    }
  };

  const handleTestTelegram = async () => {
    if (!testChatId.trim()) return;
    setBusy(true);
    try {
      await api.post("/daily-ops/test-telegram", { chatId: testChatId.trim() });
      toast.success("Test message sent via @AgencyBot!");
    } catch (err: any) {
      toast.error(err?.message || "Telegram test failed");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateSettings = async (patch: Record<string, any>) => {
    setBusy(true);
    try {
      await api.patch("/daily-ops/settings", patch);
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update settings");
    } finally {
      setBusy(false);
    }
  };

  const agency = liveData?.agencyMetrics || {};
  const employees = liveData?.employeeMetrics || [];
  const clients = liveData?.clientMetrics || [];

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
              onClick={() => setTab(t.id as any)}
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

      {error && (
        <div className="p-4 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-sm">
          {error}
        </div>
      )}

      {tab === "live" && (
        <div className="space-y-6">
          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-card p-4 rounded-xl border">
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Reporting Date (IST)</label>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Department</label>
              <input
                type="text"
                placeholder="Filter department..."
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Employee</label>
              <select
                value={employeeFilter}
                onChange={(e) => setEmployeeFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              >
                <option value="">All Employees</option>
                {(liveData?.employeeMetrics || []).map((e: any) => (
                  <option key={e.employeeId} value={e.employeeId}>
                    {e.employeeName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">Client</label>
              <select
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-sm"
              >
                <option value="">All Clients</option>
                {(liveData?.clientMetrics || []).map((c: any) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.clientName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Agency KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: "Completed Today", value: agency.completedToday ?? 0, tone: "text-emerald-600" },
              { label: "In Progress", value: agency.inProgress ?? 0, tone: "text-blue-600" },
              { label: "Overdue at Cutoff", value: agency.overdueAtCutoff ?? 0, tone: "text-red-600" },
              { label: "Blocked", value: agency.blocked ?? 0, tone: "text-amber-600" },
              { label: "Missing Owner", value: agency.missingOwner ?? 0, tone: "text-purple-600" },
            ].map((k) => (
              <div key={k.label} className="bg-card p-4 rounded-xl border">
                <div className="text-xs text-muted-foreground">{k.label}</div>
                <div className={`text-2xl font-bold mt-1 ${k.tone}`}>{loading ? "…" : k.value}</div>
              </div>
            ))}
          </div>

          {/* Source Metadata Notice */}
          {liveData?.sourceMetadata?.tasksWithoutEventHistory > 0 && (
            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <span>{liveData.sourceMetadata.historyCoverageNote}</span>
            </div>
          )}

          {/* Employee-wise Activity */}
          <div className="bg-card rounded-xl border overflow-hidden">
            <div className="p-4 border-b flex items-center justify-between">
              <h2 className="font-semibold flex items-center gap-2">
                <Users className="h-4 w-4" /> Employee-Wise Activity (Management Only)
              </h2>
              <span className="text-xs text-muted-foreground">Distinguishes completed-by vs assigned-to</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-3">Employee</th>
                    <th className="text-left p-3">Dept</th>
                    <th className="text-right p-3">Done By Emp</th>
                    <th className="text-right p-3">In Progress</th>
                    <th className="text-right p-3">Pending</th>
                    <th className="text-right p-3">Overdue</th>
                    <th className="text-right p-3">Blocked</th>
                    <th className="text-right p-3">Approvals</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {employees.map((e: any) => (
                    <tr key={e.employeeId} className="hover:bg-muted/30">
                      <td className="p-3 font-medium">{e.employeeName}</td>
                      <td className="p-3 text-muted-foreground">{e.department}</td>
                      <td className="p-3 text-right font-semibold text-emerald-600">{e.completedByEmployeeToday}</td>
                      <td className="p-3 text-right">{e.inProgress}</td>
                      <td className="p-3 text-right">{e.pending}</td>
                      <td className="p-3 text-right text-red-600 font-medium">{e.overdue}</td>
                      <td className="p-3 text-right text-amber-600 font-medium">{e.blocked}</td>
                      <td className="p-3 text-right">{e.awaitingApproval}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Overdue & Missing Owner drilldown */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-card rounded-xl border p-4 space-y-2">
              <h3 className="font-semibold text-sm flex items-center gap-1.5 text-red-600">
                <Clock className="h-4 w-4" /> Overdue Tasks at Cutoff
              </h3>
              {(agency.overdueTaskItems || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No overdue tasks at cutoff.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {agency.overdueTaskItems.map((t: any) => (
                    <li key={t.id} className="flex items-center justify-between p-2 rounded bg-muted/40">
                      <button onClick={() => setLocation("/tasks")} className="font-medium hover:underline text-left">
                        {t.title}
                      </button>
                      <span className="text-muted-foreground">{t.assigneeName}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-card rounded-xl border p-4 space-y-2">
              <h3 className="font-semibold text-sm flex items-center gap-1.5 text-purple-600">
                <ShieldAlert className="h-4 w-4" /> Missing Task Owners
              </h3>
              {(agency.unassignedTaskItems || []).length === 0 ? (
                <p className="text-xs text-muted-foreground">All active tasks have owners.</p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {agency.unassignedTaskItems.map((t: any) => (
                    <li key={t.id} className="flex items-center justify-between p-2 rounded bg-muted/40">
                      <button onClick={() => setLocation("/tasks")} className="font-medium hover:underline text-left">
                        {t.title}
                      </button>
                      <span className="text-muted-foreground">{t.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Client-wise Progress */}
          <div className="bg-card rounded-xl border overflow-hidden">
            <div className="p-4 border-b">
              <h2 className="font-semibold">Client-Wise Deliverable Progress</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-3">Client</th>
                    <th className="text-right p-3">Active Projects</th>
                    <th className="text-right p-3">Completed Today</th>
                    <th className="text-right p-3">Remaining</th>
                    <th className="text-right p-3">Overdue</th>
                    <th className="text-right p-3">Approvals</th>
                    <th className="text-right p-3">Content Published</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {clients.map((c: any) => (
                    <tr key={c.clientId} className="hover:bg-muted/30">
                      <td className="p-3 font-medium">{c.clientName}</td>
                      <td className="p-3 text-right">{c.activeProjects}</td>
                      <td className="p-3 text-right text-emerald-600 font-semibold">{c.completedToday}</td>
                      <td className="p-3 text-right">{c.remainingTasks}</td>
                      <td className="p-3 text-right text-red-600">{c.overdueDeliverables}</td>
                      <td className="p-3 text-right">{c.pendingApprovals}</td>
                      <td className="p-3 text-right">
                        {c.contentPublished}/{c.contentTotal}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "history" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-card rounded-xl border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm">Immutable Daily Snapshots</h2>
            </div>
            <div className="space-y-2 max-h-[540px] overflow-y-auto">
              {reports.map((r) => (
                <button
                  key={r.id}
                  onClick={async () => {
                    const detail = await api.get(`/daily-ops/reports/${r.id}`);
                    setSelectedReport(detail.report);
                    setDeliveryLogs(detail.deliveryLogs || []);
                  }}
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
                    {r.triggerType} • {new Date(r.generatedAt).toLocaleString()}
                  </div>
                </button>
              ))}
            </div>
            <div className="pt-3 border-t space-y-2">
              <input
                type="text"
                placeholder="Correction reason..."
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border bg-background text-xs"
              />
              <button
                onClick={() => handleGenerateSnapshot(false, true)}
                disabled={busy}
                className="w-full py-1.5 rounded-lg border text-xs font-medium hover:bg-accent"
              >
                Create Corrected Version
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
                      Cutoff: {new Date(selectedReport.cutoffTimestamp).toLocaleString()} ({selectedReport.timezone})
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
                      onClick={() => handleDeliverRetry(selectedReport.id)}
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
                          <span className={l.status === "SENT" ? "text-emerald-600 font-semibold" : "text-red-600 font-semibold"}>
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
      )}

      {tab === "settings" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-card rounded-xl border p-4 space-y-4">
            <h2 className="font-semibold flex items-center gap-2">
              <Bot className="h-4 w-4 text-primary" /> Scheduler &amp; Channel Configuration
            </h2>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between p-2.5 rounded bg-muted/40">
                <span>Telegram Bot (@AgencyBot)</span>
                <span className={settingsData?.credentialsStatus?.telegramConfigured ? "text-emerald-600 font-semibold" : "text-amber-600"}>
                  {settingsData?.credentialsStatus?.telegramConfigured ? "Configured on Server" : "Missing TELEGRAM_BOT_TOKEN"}
                </span>
              </div>
              <div className="flex items-center justify-between p-2.5 rounded bg-muted/40">
                <span>Meta WhatsApp Business Cloud API</span>
                <span className={settingsData?.credentialsStatus?.whatsappConfigured ? "text-emerald-600 font-semibold" : "text-muted-foreground"}>
                  {settingsData?.credentialsStatus?.whatsappConfigured ? "Configured on Server" : "Add WHATSAPP_ACCESS_TOKEN & PHONE_NUMBER_ID in .env"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(settingsData?.settings?.schedulerEnabled)}
                  onChange={(e) => handleUpdateSettings({ schedulerEnabled: e.target.checked })}
                />
                <span>Auto 7:00 PM IST Cron</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(settingsData?.settings?.telegramEnabled)}
                  onChange={(e) => handleUpdateSettings({ telegramEnabled: e.target.checked })}
                />
                <span>Telegram Delivery</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(settingsData?.settings?.whatsappEnabled)}
                  onChange={(e) => handleUpdateSettings({ whatsappEnabled: e.target.checked })}
                />
                <span>WhatsApp Cloud API</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(settingsData?.settings?.aiSummaryEnabled)}
                  onChange={(e) => handleUpdateSettings({ aiSummaryEnabled: e.target.checked })}
                />
                <span>Optional AI Summary</span>
              </label>
            </div>

            <div className="pt-3 border-t space-y-2">
              <label className="text-xs font-medium block">Test @AgencyBot Delivery (Enter your Telegram Chat ID)</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="e.g. 123456789"
                  value={testChatId}
                  onChange={(e) => setTestChatId(e.target.value)}
                  className="flex-1 px-3 py-1.5 rounded-lg border bg-background text-sm"
                />
                <button
                  onClick={handleTestTelegram}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-medium"
                >
                  Send Test
                </button>
              </div>
            </div>
          </div>

          <div className="bg-card rounded-xl border p-4 space-y-4">
            <h2 className="font-semibold">Management Recipients</h2>
            <form onSubmit={handleAddRecipient} className="grid grid-cols-2 gap-2 text-sm">
              <input
                type="text"
                placeholder="Manager Name"
                value={newRecip.name}
                onChange={(e) => setNewRecip({ ...newRecip, name: e.target.value })}
                required
                className="px-3 py-1.5 rounded-lg border bg-background"
              />
              <select
                value={newRecip.channel}
                onChange={(e) => setNewRecip({ ...newRecip, channel: e.target.value })}
                className="px-3 py-1.5 rounded-lg border bg-background"
              >
                <option value="TELEGRAM">Telegram</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="BOTH">Both</option>
              </select>
              {(newRecip.channel === "TELEGRAM" || newRecip.channel === "BOTH") && (
                <input
                  type="text"
                  placeholder="Telegram Chat ID"
                  value={newRecip.telegramChatId}
                  onChange={(e) => setNewRecip({ ...newRecip, telegramChatId: e.target.value })}
                  className="px-3 py-1.5 rounded-lg border bg-background col-span-2"
                />
              )}
              {(newRecip.channel === "WHATSAPP" || newRecip.channel === "BOTH") && (
                <input
                  type="text"
                  placeholder="WhatsApp Phone (+91...)"
                  value={newRecip.whatsappPhone}
                  onChange={(e) => setNewRecip({ ...newRecip, whatsappPhone: e.target.value })}
                  className="px-3 py-1.5 rounded-lg border bg-background col-span-2"
                />
              )}
              <button
                type="submit"
                disabled={busy}
                className="col-span-2 py-2 rounded-lg bg-primary text-primary-foreground font-medium flex items-center justify-center gap-1"
              >
                <Plus className="h-4 w-4" /> Add Recipient
              </button>
            </form>

            <div className="space-y-2">
              {recipients.map((r) => (
                <div key={r.id} className="flex items-center justify-between p-2.5 rounded-lg border text-xs">
                  <div>
                    <div className="font-medium">
                      {r.name} ({r.channel})
                    </div>
                    <div className="text-muted-foreground">
                      {r.telegramChatId ? `TG: ${r.telegramChatId}` : ""} {r.whatsappPhone ? `WA: ${r.whatsappPhone}` : ""}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      if (!(await confirmAction({ title: `Remove ${r.name}?`, description: "This recipient will no longer receive daily reports.", confirmLabel: "Remove" }))) return;
                      await api.delete(`/daily-ops/recipients/${r.id}`);
                      await loadAll();
                    }}
                    className="p-1.5 text-destructive hover:bg-destructive/10 rounded"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
