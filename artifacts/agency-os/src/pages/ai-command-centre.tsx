import { toast } from "sonner";
import { formatINR } from "@/lib/money";
import { useConfirm } from "@/components/common/confirm-dialog";
import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Brain,
  CheckCircle2,
  Cpu,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { apiJson, errorMessage } from "@/lib/api-fetch";

interface AiSettings {
  killSwitchEnabled?: boolean;
  shadowModeEnabled?: boolean;
  activeModel?: string;
  paidFallbackEnabled?: boolean;
}
interface AiStatus {
  settings?: AiSettings;
  ollama?: { available?: boolean };
  pendingBatchesCount?: number;
  profilesCount?: number;
}
interface BatchItem {
  id: string;
  title: string;
  matchReasons?: { reasons?: string[] } | null;
  approvedAssigneeId?: string | null;
  recommendedAssigneeId?: string | null;
  approvedAssigneeName?: string | null;
  recommendedAssigneeName?: string | null;
  matchScore?: number | null;
  dueDate?: string | null;
  status?: string | null;
}
interface Batch {
  id: string;
  batchCode: string;
  title: string;
  status: string;
  summary?: string | null;
  items?: BatchItem[];
}
interface Profile {
  id: string;
  userId: string;
  userName: string;
  department?: string | null;
  specializations?: string[] | null;
  qualityScore: number;
  deadlineReliabilityPct: number;
  approvedSamplesCount: number;
  revisionRatePct: number;
}
interface Memory { id: string; title: string; content: string }
interface ClientHealth { clientId: string; companyName: string; overdueTasks: number; atRiskPosts72h: number; riskLevel: string }
interface Insights {
  financials?: { month?: string; billedThisMonth?: number | null; spentThisMonth?: number | null };
  bottleneckCount72h?: number;
  clientHealth?: ClientHealth[];
}
interface Rule { id: string; name: string; triggerEvent: string; conditionText: string; actionText: string; isActive?: boolean }
interface ChatReply { conversationId?: string; reply: string; providerUsed?: string; modelUsed?: string }
type Tab = "chat" | "batches" | "profiles" | "insights" | "memory";

/** GET/POST/PATCH under /api/ai-ops. Throws ApiError carrying the server message. */
function aiApi<T = unknown>(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
  return apiJson<T>(`/api/ai-ops${path}`, { method, body, signal });
}

const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export default function AiCommandCentrePage() {
  const confirmAction = useConfirm();
  const [tab, setTab] = useState<Tab>("chat");
  const [statusData, setStatusData] = useState<AiStatus | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newRule, setNewRule] = useState({ name: "", triggerEvent: "DEADLINE_RISK_48H", conditionText: "", actionText: "" });
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Array<{ role: string; content: string; providerUsed?: string; modelUsed?: string }>>([
    {
      role: "assistant",
      content:
        'Agency OS AI COO ready. Try: "Acme Dental ka shoot complete ho gaya. 6 reels aur 15 photos hain. Editing assign kar do." or "Who is free tomorrow?"',
    },
  ]);
  const [chatInput, setChatInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [itemOverrides, setItemOverrides] = useState<
    Record<string, { assigneeId?: string | null; status?: "APPROVED" | "REJECTED" }>
  >({});

  const loadAll = useCallback(async () => {
    try {
      const [st, b, p, m, ins, r] = await Promise.all([
        aiApi<AiStatus>("/status"),
        aiApi<Batch[]>("/batches"),
        aiApi<Profile[]>("/employee-intelligence"),
        aiApi<Memory[]>("/memory"),
        aiApi<Insights>("/insights"),
        aiApi<Rule[]>("/rules"),
      ]);
      setStatusData(st);
      setBatches(asArray<Batch>(b));
      setProfiles(asArray<Profile>(p));
      setMemories(asArray<Memory>(m));
      setInsights(ins);
      setRules(asArray<Rule>(r));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err, "Could not load the AI Command Centre"));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /** One guarded write. Returns true when it succeeded; the failure toast is shown here. */
  const run = async (fn: () => Promise<void>, failure: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (err) {
      toast.error(errorMessage(err, failure));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || busy) return;
    const msg = chatInput.trim();
    setChatInput("");
    setMessages((prev) => [...prev, { role: "user", content: msg }]);
    setBusy(true);
    try {
      const res = await aiApi<ChatReply>("/chat", "POST", { message: msg, conversationId });
      if (res.conversationId) setConversationId(res.conversationId);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: res.reply, providerUsed: res.providerUsed, modelUsed: res.modelUsed },
      ]);
      await loadAll();
    } catch (err) {
      setMessages((prev) => [...prev, { role: "assistant", content: `Error: ${errorMessage(err, "The AI could not answer")}` }]);
    } finally {
      setBusy(false);
    }
  };

  const toggleSetting = async (field: "killSwitchEnabled" | "shadowModeEnabled", val: boolean) => {
    const label = field === "killSwitchEnabled" ? "AI kill switch" : "AI shadow mode";
    if (!(await confirmAction({
      title: `${val ? "Turn on" : "Turn off"} the ${label}?`,
      description: field === "killSwitchEnabled"
        ? (val ? "All AI automation will stop acting until the kill switch is turned off." : "AI automation will be allowed to act again.")
        : (val ? "AI actions will only be simulated." : "AI actions will be applied for real."),
      confirmLabel: val ? "Turn on" : "Turn off",
      destructive: false,
    }))) return;
    await run(async () => {
      await aiApi("/settings", "PATCH", { [field]: val });
      await loadAll();
      toast.success(`${label} ${val ? "turned on" : "turned off"}`);
    }, "Could not update the AI setting");
  };

  const handleBatchAction = async (batchId: string, action: "approve" | "reject" | "rollback", itemsList: BatchItem[] = []) => {
    const verb = action === "approve" ? "Approve and execute" : action === "reject" ? "Reject" : "Roll back";
    if (!(await confirmAction({
      title: `${verb} this AI batch?`,
      description: action === "approve"
        ? "The proposed assignments and actions will be applied."
        : action === "reject"
        ? "The batch will be rejected and nothing will be applied."
        : "The changes made by this batch will be reverted.",
      confirmLabel: verb,
      destructive: action !== "approve",
    }))) return;
    await run(async () => {
      const overridesPayload =
        action === "approve"
          ? itemsList
              .map((it) => ({ itemId: it.id, ...itemOverrides[it.id] }))
              .filter((o) => o.assigneeId !== undefined || o.status !== undefined)
          : undefined;
      await aiApi(
        `/batches/${encodeURIComponent(batchId)}/${action}`,
        "POST",
        action === "reject"
          ? { reason: "Rejected by manager" }
          : action === "rollback"
          ? { reason: "Rolled back by manager" }
          : { itemOverrides: overridesPayload }
      );
      await loadAll();
      toast.success(action === "approve" ? "Batch approved and executed" : action === "reject" ? "Batch rejected" : "Batch rolled back");
    }, `Could not ${action} the batch`);
  };

  const settings: AiSettings = statusData?.settings || {};
  const ollama = statusData?.ollama || {};

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Brain className="h-6 w-6 text-primary" />
            Agency OS AI Command Centre
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Local-first AI COO, Shoot-to-Production Assignment Studio &amp; Evidence-Based Creative Intelligence.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => toggleSetting("shadowModeEnabled", !settings.shadowModeEnabled)}
            disabled={busy}
            className={cn(
              "px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5",
              settings.shadowModeEnabled ? "bg-warning/15 border-warning/40 text-warning" : "hover:bg-accent"
            )}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Shadow Mode: {settings.shadowModeEnabled ? "ON" : "OFF"}
          </button>

          <button
            onClick={() => toggleSetting("killSwitchEnabled", !settings.killSwitchEnabled)}
            disabled={busy}
            className={cn(
              "px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5",
              settings.killSwitchEnabled
                ? "bg-destructive-solid text-white border-destructive-solid"
                : "hover:bg-destructive/10 text-destructive border-destructive/30"
            )}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            AI Kill Switch: {settings.killSwitchEnabled ? "ENGAGED" : "READY"}
          </button>
        </div>
      </div>

      {/* Infrastructure Telemetry Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-card p-3.5 rounded-xl border">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5 text-primary" /> Local AI Engine
          </div>
          <div className="text-sm font-bold mt-1">
            {ollama.available ? `Ollama Online (${settings.activeModel})` : "Deterministic Fallback Active"}
          </div>
        </div>
        <div className="bg-card p-3.5 rounded-xl border">
          <div className="text-xs text-muted-foreground">Pending Approval Batches</div>
          <div className="text-xl font-bold mt-0.5 text-primary">{statusData?.pendingBatchesCount ?? 0}</div>
        </div>
        <div className="bg-card p-3.5 rounded-xl border">
          <div className="text-xs text-muted-foreground">Employee Intelligence Profiles</div>
          <div className="text-xl font-bold mt-0.5">{statusData?.profilesCount ?? 0}</div>
        </div>
        <div className="bg-card p-3.5 rounded-xl border">
          <div className="text-xs text-muted-foreground">Paid Fallback Policy</div>
          <div className={cn("text-sm font-bold mt-1", settings.paidFallbackEnabled ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>
            {statusData ? (settings.paidFallbackEnabled ? "Paid fallback enabled" : "Local only (paid fallback disabled)") : "..."}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-2 border-b pb-2">
        {[
          { id: "chat", label: "AI COO Chat", icon: Bot },
          { id: "batches", label: `Assignment Studio (${batches.filter((b) => b.status === "PENDING_APPROVAL").length})`, icon: Play },
          { id: "profiles", label: "Employee Intelligence", icon: Users },
          { id: "insights", label: "Insights & Rules", icon: Sparkles },
          { id: "memory", label: "Agency Memory", icon: History },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id as Tab)}
              className={cn(
                "px-3 py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5",
                tab === t.id ? "bg-primary text-primary-foreground" : "hover:bg-accent text-muted-foreground"
              )}
            >
              <Icon className="h-4 w-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loadError && (
        <div role="alert" className="p-4 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-sm flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadAll()} className="px-2.5 py-1 rounded border border-destructive/40 text-xs font-medium">
            Retry
          </button>
        </div>
      )}

      {tab === "chat" && (
        <div className="bg-card rounded-xl border p-4 space-y-4">
          <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
            {messages.map((m, i) => (
              <div
                key={i}
                className={cn(
                  "p-3 rounded-xl text-sm whitespace-pre-wrap",
                  m.role === "user" ? "bg-primary text-primary-foreground ml-12" : "bg-muted/60 mr-12"
                )}
              >
                <div>{m.content}</div>
                {m.modelUsed && (
                  <div className="text-xs opacity-70 mt-1">
                    Engine: {m.providerUsed} ({m.modelUsed})
                  </div>
                )}
              </div>
            ))}
          </div>
          <form onSubmit={handleSend} className="flex gap-2">
            <input aria-label="Message to the AI assistant"
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder='Ask AI COO (e.g. "Acme Dental ka shoot complete ho gaya, 6 reels aur 15 photos hain...")'
              className="flex-1 px-3 py-2 rounded-lg border bg-background text-sm"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium flex items-center gap-1.5"
            >
              <Send className="h-4 w-4" /> Send
            </button>
          </form>
        </div>
      )}

      {tab === "batches" && (
        <div className="space-y-4">
          {batches.length === 0 ? (
            <div className="bg-card rounded-xl border p-8 text-center text-sm text-muted-foreground">
              No AI assignment batches proposed yet. Describe a completed shoot in AI COO Chat to generate one.
            </div>
          ) : (
            batches.map((b) => (
              <div key={b.id} className="bg-card rounded-xl border p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold flex items-center gap-2">
                      <span>{b.batchCode}</span>
                      <span>•</span>
                      <span>{b.title}</span>
                      <span className="text-xs px-2 py-0.5 rounded bg-muted">{b.status}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">{b.summary}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {b.status === "PENDING_APPROVAL" && (
                      <>
                        <button
                          onClick={() => handleBatchAction(b.id, "approve", b.items)}
                          disabled={busy}
                          className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve &amp; Execute All
                        </button>
                        <button
                          onClick={() => handleBatchAction(b.id, "reject")}
                          disabled={busy}
                          className="px-3 py-1.5 rounded-lg border text-xs font-semibold text-destructive flex items-center gap-1"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Reject
                        </button>
                      </>
                    )}
                    {b.status === "EXECUTED" && (
                      <button
                        onClick={() => handleBatchAction(b.id, "rollback")}
                        disabled={busy}
                        className="px-3 py-1.5 rounded-lg border text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Rollback Batch
                      </button>
                    )}
                  </div>
                </div>
                <div className="divide-y border rounded-lg">
                  {(b.items || []).map((it) => {
                    const ov = itemOverrides[it.id] || {};
                    const currentAssignee = ov.assigneeId !== undefined ? ov.assigneeId : it.approvedAssigneeId || it.recommendedAssigneeId || "";
                    const isSkipped = ov.status === "REJECTED";
                    return (
                      <div key={it.id} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className={cn(isSkipped && "opacity-50")}>
                          <div className="font-medium">{it.title}</div>
                          <div className="text-muted-foreground">
                            {(it.matchReasons?.reasons || []).join(" • ") || "Matched from profile"}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {b.status === "PENDING_APPROVAL" ? (
                            <>
                              <select aria-label="Assignee override"
                                value={currentAssignee || ""}
                                onChange={(e) =>
                                  setItemOverrides((prev) => ({
                                    ...prev,
                                    [it.id]: { ...prev[it.id], assigneeId: e.target.value || null },
                                  }))
                                }
                                className="px-2 py-1 rounded border bg-background text-xs"
                              >
                                <option value="">-- Unassigned --</option>
                                {profiles.map((p) => (
                                  <option key={p.userId} value={p.userId}>
                                    {p.userName} ({p.qualityScore}/100)
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  setItemOverrides((prev) => ({
                                    ...prev,
                                    [it.id]: { ...prev[it.id], status: isSkipped ? "APPROVED" : "REJECTED" },
                                  }))
                                }
                                className={cn(
                                  "px-2 py-1 rounded border text-xs",
                                  isSkipped ? "bg-destructive/15 text-destructive border-destructive/30" : "hover:bg-accent"
                                )}
                              >
                                {isSkipped ? "Skipped" : "Skip"}
                              </button>
                            </>
                          ) : (
                            <div className="text-right">
                              <div className="font-semibold">{it.approvedAssigneeName || it.recommendedAssigneeName}</div>
                              <div className="text-muted-foreground">
                                Score: {it.matchScore}/100 • Due: {it.dueDate} • {it.status}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "profiles" && (
        <div className="bg-card rounded-xl border p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm">Evidence-Based Creative Intelligence Profiles</h2>
            <button
              onClick={() =>
                run(async () => {
                  await aiApi("/employee-intelligence/recompute", "POST", {});
                  await loadAll();
                  toast.success("Profiles recomputed");
                }, "Could not recompute the profiles")
              }
              disabled={busy}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 hover:bg-accent"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Recompute From Approved Work
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="text-left p-2.5">Employee</th>
                  <th className="text-left p-2.5">Specializations</th>
                  <th className="text-right p-2.5">Quality</th>
                  <th className="text-right p-2.5">Reliability</th>
                  <th className="text-right p-2.5">Approved Samples</th>
                  <th className="text-right p-2.5">Revision Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {profiles.map((p) => (
                  <tr key={p.id}>
                    <td className="p-2.5 font-medium">
                      {p.userName} <span className="text-xs text-muted-foreground">({p.department})</span>
                    </td>
                    <td className="p-2.5 text-xs">{(p.specializations || []).join(", ") || "General"}</td>
                    <td className="p-2.5 text-right font-semibold">{p.qualityScore}/100</td>
                    <td className="p-2.5 text-right">{p.deadlineReliabilityPct}%</td>
                    <td className="p-2.5 text-right">{p.approvedSamplesCount}</td>
                    <td className="p-2.5 text-right">{p.revisionRatePct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "insights" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-card rounded-xl border p-4 space-y-3">
            <h2 className="font-semibold text-sm">Client Health &amp; 72h Deliverable Risk</h2>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-muted/40">
                <div className="text-muted-foreground">Billed ({insights?.financials?.month})</div>
                <div className="font-bold text-sm mt-0.5">{insights?.financials?.billedThisMonth === null ? "No access" : formatINR(Number(insights?.financials?.billedThisMonth || 0))}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-muted/40">
                <div className="text-muted-foreground">Expenses</div>
                <div className="font-bold text-sm mt-0.5">{insights?.financials?.spentThisMonth === null ? "No access" : formatINR(Number(insights?.financials?.spentThisMonth || 0))}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-muted/40">
                <div className="text-muted-foreground">72h At-Risk Posts</div>
                <div className="font-bold text-sm mt-0.5 text-amber-700 dark:text-amber-400">{insights?.bottleneckCount72h ?? 0}</div>
              </div>
            </div>
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {(insights?.clientHealth || []).map((c) => (
                <div key={c.clientId} className="flex items-center justify-between p-2 rounded border text-xs">
                  <span className="font-medium">{c.companyName}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">Overdue: {c.overdueTasks} • 72h Risk: {c.atRiskPosts72h}</span>
                    <span
                      className={cn(
                        "px-2 py-0.5 rounded font-semibold",
                        c.riskLevel === "HIGH"
                          ? "bg-destructive/15 text-destructive"
                          : c.riskLevel === "MEDIUM"
                          ? "bg-warning/15 text-warning"
                          : "bg-success/15 text-success"
                      )}
                    >
                      {c.riskLevel}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-card rounded-xl border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm">AI Workflow Automation Rules</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const res = await aiApi<{ evaluatedRules?: number; alertsTriggered?: number }>("/rules/evaluate", "POST", {});
                    toast.success(`Evaluated ${res.evaluatedRules ?? 0} rule(s); ${res.alertsTriggered ?? 0} alert(s) triggered.`);
                    await loadAll();
                  }, "Could not run the rules")
                }
                className="px-2.5 py-1 rounded border text-xs font-medium hover:bg-accent"
              >
                Run Rules Now
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await run(async () => {
                  await aiApi("/rules", "POST", {
                    ...newRule,
                    name: newRule.name.trim(),
                    conditionText: newRule.conditionText.trim(),
                    actionText: newRule.actionText.trim(),
                  });
                  setNewRule({ name: "", triggerEvent: "DEADLINE_RISK_48H", conditionText: "", actionText: "" });
                  await loadAll();
                  toast.success("Rule added");
                }, "Could not add the rule");
              }}
              className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs"
            >
              <input aria-label="Rule name"
                type="text"
                placeholder="Rule name"
                value={newRule.name}
                onChange={(e) => setNewRule({ ...newRule, name: e.target.value })}
                required
                className="px-2.5 py-1.5 rounded border bg-background"
              />
              <select aria-label="Trigger event"
                value={newRule.triggerEvent}
                onChange={(e) => setNewRule({ ...newRule, triggerEvent: e.target.value })}
                className="px-2.5 py-1.5 rounded border bg-background"
              >
                <option value="DEADLINE_RISK_48H">48h Deadline Risk</option>
                <option value="SHOOT_COMPLETED">Shoot Completed</option>
                <option value="DAILY_CUTOFF">7 PM Daily Cutoff</option>
              </select>
              <input aria-label="Condition"
                type="text"
                placeholder="Condition (e.g. Post in IDEA < 48h)"
                value={newRule.conditionText}
                onChange={(e) => setNewRule({ ...newRule, conditionText: e.target.value })}
                required
                className="px-2.5 py-1.5 rounded border bg-background sm:col-span-2"
              />
              <input aria-label="Action"
                type="text"
                placeholder="Action (e.g. Notify Agency OS management)"
                value={newRule.actionText}
                onChange={(e) => setNewRule({ ...newRule, actionText: e.target.value })}
                required
                className="px-2.5 py-1.5 rounded border bg-background sm:col-span-2"
              />
              <button type="submit" disabled={busy} className="sm:col-span-2 py-1.5 rounded bg-primary text-primary-foreground font-medium">
                Add Workflow Rule
              </button>
            </form>
            <div className="space-y-1.5">
              {rules.map((r) => (
                <div key={r.id} className="flex items-center justify-between p-2 rounded border text-xs">
                  <div>
                    <div className="font-semibold">{r.name} ({r.triggerEvent})</div>
                    <div className="text-muted-foreground">{r.conditionText} → {r.actionText}</div>
                  </div>
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await aiApi(`/rules/${encodeURIComponent(r.id)}`, "PATCH", { isActive: !r.isActive });
                        await loadAll();
                      }, "Could not update the rule")
                    }
                    className="px-2 py-1 rounded border text-xs"
                  >
                    {r.isActive ? "Active" : "Paused"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "memory" && (
        <div className="bg-card rounded-xl border p-4 space-y-2">
          {memories.length === 0 ? (
            <p className="text-sm text-muted-foreground">No AI decision memories recorded yet.</p>
          ) : (
            memories.map((m) => (
              <div key={m.id} className="p-3 rounded-lg border text-xs">
                <div className="font-semibold">{m.title}</div>
                <div className="text-muted-foreground mt-0.5">{m.content}</div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
