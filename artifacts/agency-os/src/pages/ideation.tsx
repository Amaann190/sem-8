import { safeHttpUrl } from "@/lib/pdf-utils";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useListClients } from "@workspace/api-client-react";
import { useAssignableUsers } from "@/hooks/use-assignable-users";
import { toast } from "sonner";
import { useAuth } from "@/App";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Lightbulb, Plus, Link2, CheckCircle2, XCircle, RotateCcw, Send,
  FileSpreadsheet, FileText, Trash2, AlertTriangle, ExternalLink, Calendar,
} from "lucide-react";
import {
  exportMonthlyIdeationExcel,
  exportMonthlyIdeationPdf,
  type IdeationExportItem,
  type IdeationExportOverview,
} from "@/lib/ideation-export";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";

const CONTENT_TYPES = ["REEL", "STATIC_POST", "CAROUSEL", "STORY", "AD", "OTHER"] as const;
const REF_TYPES = ["URL", "INSTAGRAM", "YOUTUBE", "PINTEREST", "IMAGE", "VIDEO", "COMPETITOR", "BRAND_GUIDELINE", "INTERNAL_NOTE"] as const;

/** An idea row as the list endpoint returns it: the export shape plus the ids the edit form needs. */
type IdeaRow = IdeationExportItem & {
  clientId?: string | null;
  requiredAssets?: string | null;
  complexity?: string | null;
  assignedIdeatorId?: string | null;
  reviewerId?: string | null;
  createdBy?: string | null;
  reviewerComments?: string | null;
  rejectionReason?: string | null;
  reopenReason?: string | null;
};

interface PlanRow { id: string; clientId: string; month: string; targets: Record<string, number> }

const ZERO_TARGETS: Record<string, number> = { REEL: 0, STATIC_POST: 0, CAROUSEL: 0, STORY: 0, AD: 0, OTHER: 0 };

const EMPTY_FORM = {
  clientId: "",
  campaignName: "",
  month: "",
  proposedDate: "",
  contentType: "REEL",
  contentPillar: "",
  title: "",
  mainConcept: "",
  creativeDirection: "",
  objective: "",
  targetAudience: "",
  hook: "",
  outline: "",
  captionDirection: "",
  cta: "",
  requiredAssets: "",
  complexity: "MEDIUM",
  assignedIdeatorId: "",
  reviewerId: "",
};
type IdeaForm = typeof EMPTY_FORM;

const REVIEW_LABEL: Record<string, string> = {
  APPROVED: "Approve this idea and send it to production?",
  REJECTED: "Reject this idea?",
  CHANGES_REQUESTED: "Send this idea back for changes?",
  REOPEN: "Reopen this idea?",
};

export default function IdeationPage() {
  const confirmAction = useConfirm();
  const { user } = useAuth();
  const qc = useQueryClient();
  // The agency works in IST; the UTC date would show the wrong month for the first hours of a month.
  const currentMonth = currentMonthIST();

  const [clientId, setClientId] = useState<string>("ALL");
  const [month, setMonth] = useState<string>(currentMonth);
  const [contentType, setContentType] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [ideatorFilter, setIdeatorFilter] = useState<string>("ALL");

  const [planOpen, setPlanOpen] = useState(false);
  const [planTargets, setPlanTargets] = useState<Record<string, number>>(ZERO_TARGETS);

  const [ideaDialogOpen, setIdeaDialogOpen] = useState(false);
  const [activeIdea, setActiveIdea] = useState<IdeaRow | null>(null);
  const [form, setForm] = useState<IdeaForm>({ ...EMPTY_FORM, month: currentMonth });

  const [newRef, setNewRef] = useState({ type: "INSTAGRAM", title: "", url: "", notes: "" });
  const [savedForm, setSavedForm] = useState<IdeaForm>({ ...EMPTY_FORM, month: currentMonth });
  const [reviewComment, setReviewComment] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // blocks a second click before React re-renders the disabled state

  const { data: clients = [] } = useListClients();
  const users = useAssignableUsers() ?? [];
  const { data: access } = useQuery({
    queryKey: ["/api/ideation/access"],
    queryFn: ({ signal }) => apiJson<{ create: boolean; edit: boolean; approve: boolean }>("/api/ideation/access", { signal }),
  });
  const canCreate = access?.create === true;
  const canEdit = access?.edit === true;
  const canApprove = access?.approve === true;

  const { data: overview, isError: overviewFailed, error: overviewError } = useQuery<IdeationExportOverview>({
    queryKey: ["/api/ideation/overview", clientId, month],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams();
      if (clientId !== "ALL") p.set("clientId", clientId);
      if (month) p.set("month", month);
      return apiJson<IdeationExportOverview>(`/api/ideation/overview?${p.toString()}`, { signal });
    },
  });

  const { data: plans = [], isError: plansFailed } = useQuery<PlanRow[]>({
    queryKey: ["/api/ideation/plans", clientId, month],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams();
      if (clientId !== "ALL") p.set("clientId", clientId);
      if (month) p.set("month", month);
      return apiJson<PlanRow[]>(`/api/ideation/plans?${p.toString()}`, { signal });
    },
  });

  const {
    data: ideas = [], isLoading, isError: ideasFailed, error: ideasError, refetch: refetchIdeas,
  } = useQuery<IdeaRow[]>({
    queryKey: ["/api/ideation/ideas", clientId, month, contentType, statusFilter, ideatorFilter],
    queryFn: ({ signal }) => {
      const p = new URLSearchParams();
      if (clientId !== "ALL") p.set("clientId", clientId);
      if (month) p.set("month", month);
      if (contentType !== "ALL") p.set("contentType", contentType);
      if (statusFilter !== "ALL") p.set("status", statusFilter);
      if (ideatorFilter !== "ALL") p.set("assignedIdeatorId", ideatorFilter);
      return apiJson<IdeaRow[]>(`/api/ideation/ideas?${p.toString()}`, { signal });
    },
  });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["/api/ideation/ideas"] });
    qc.invalidateQueries({ queryKey: ["/api/ideation/overview"] });
    qc.invalidateQueries({ queryKey: ["/api/ideation/plans"] });
  };

  /** Run one write at a time; the ref stops a double click that lands before the button is disabled. */
  async function runBusy<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusy(true);
    try {
      return await fn();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function openPlanDialog() {
    // Start from what is already saved for this client and month (summed, as the page totals them), not invented numbers.
    const base = { ...ZERO_TARGETS };
    if (clientId !== "ALL") {
      for (const plan of plans.filter((p) => p.clientId === clientId)) {
        for (const [k, v] of Object.entries(plan.targets || {})) base[k] = (base[k] || 0) + (Number(v) || 0);
      }
    }
    setPlanTargets(base);
    setPlanOpen(true);
  }

  function openNewIdea() {
    setActiveIdea(null);
    const blank: IdeaForm = {
      ...EMPTY_FORM,
      clientId: clientId !== "ALL" ? clientId : (clients[0]?.id || ""),
      month: month || currentMonth,
      assignedIdeatorId: user?.id || "",
    };
    setForm(blank);
    setSavedForm(blank);
    setReviewComment("");
    setIdeaDialogOpen(true);
  }

  function openEditIdea(idea: IdeaRow) {
    setActiveIdea(idea);
    const opened: IdeaForm = {
      clientId: idea.clientId || "",
      campaignName: idea.campaignName || "",
      month: idea.month || currentMonth,
      proposedDate: idea.proposedDate || "",
      contentType: idea.contentType || "REEL",
      contentPillar: idea.contentPillar || "",
      title: idea.title || "",
      mainConcept: idea.mainConcept || "",
      creativeDirection: idea.creativeDirection || "",
      objective: idea.objective || "",
      targetAudience: idea.targetAudience || "",
      hook: idea.hook || "",
      outline: idea.outline || "",
      captionDirection: idea.captionDirection || "",
      cta: idea.cta || "",
      requiredAssets: idea.requiredAssets || "",
      complexity: idea.complexity || "MEDIUM",
      assignedIdeatorId: idea.assignedIdeatorId || "",
      reviewerId: idea.reviewerId || "",
    };
    setForm(opened);
    setSavedForm(opened);
    setReviewComment("");
    setIdeaDialogOpen(true);
  }

  // Only changed fields are saved: the server refuses brief fields on a submitted idea even when they are unchanged.
  const changes = Object.fromEntries(
    Object.entries(form).filter(([key, value]) => value !== savedForm[key as keyof IdeaForm]),
  );
  const isDirty = Object.keys(changes).length > 0;
  /** The brief can change only while the idea is a draft or was sent back. */
  const briefLocked = Boolean(activeIdea) && (!canEdit || !["DRAFT", "CHANGES_REQUESTED"].includes(activeIdea!.status));
  const isOwnIdea = Boolean(activeIdea && user?.id && (activeIdea.assignedIdeatorId === user.id || activeIdea.createdBy === user.id));

  async function closeIdeaDialog() {
    if (isDirty && !(await confirmAction({
      title: "Discard unsaved changes?",
      description: "Your edits to this idea have not been saved.",
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
    }))) return;
    setIdeaDialogOpen(false);
  }

  /** Resolves true once the server has stored the form. */
  async function saveIdea(): Promise<boolean> {
    if (!form.clientId || !form.title.trim()) {
      toast.error("Client and Idea Title are required");
      return false;
    }
    if (activeIdea && !isDirty) {
      toast.info("No changes to save");
      return false;
    }
    const stored = await runBusy(async () => {
      try {
        const saved = await apiJson<IdeaRow>(
          activeIdea ? `/api/ideation/ideas/${encodeURIComponent(activeIdea.id)}` : "/api/ideation/ideas",
          { method: activeIdea ? "PATCH" : "POST", body: activeIdea ? changes : form },
        );
        setSavedForm(form);
        toast.success(activeIdea ? "Idea updated" : "Idea created — add references before submitting");
        refreshAll();
        setActiveIdea((prev) => prev
          ? { ...prev, ...saved, references: prev.references }
          : { ...saved, references: saved.references ?? [], clientName: saved.clientName ?? "", ideatorName: saved.ideatorName ?? "", reviewerName: saved.reviewerName ?? "" });
        return true;
      } catch (err) {
        toast.error(errorMessage(err, "Failed to save idea"));
        return false;
      }
    });
    return stored === true;
  }

  async function addReference() {
    if (!activeIdea) return;
    if (!newRef.url.trim() && !newRef.notes.trim()) {
      toast.error("Enter a reference URL or note");
      return;
    }
    if (newRef.url.trim() && !safeHttpUrl(newRef.url.trim())) {
      toast.error("The reference URL must be a valid http(s) link");
      return;
    }
    await runBusy(async () => {
      try {
        const created = await apiJson<IdeaRow["references"][number]>(
          `/api/ideation/ideas/${encodeURIComponent(activeIdea.id)}/references`,
          { method: "POST", body: { ...newRef, url: newRef.url.trim() } },
        );
        setActiveIdea((prev) => prev ? { ...prev, references: [...(prev.references || []), created] } : prev);
        setNewRef({ type: "INSTAGRAM", title: "", url: "", notes: "" });
        refreshAll();
        toast.success("Reference attached to idea");
      } catch (err) {
        toast.error(errorMessage(err, "Failed to attach reference"));
      }
    });
  }

  async function deleteReference(refId: string) {
    if (!activeIdea) return;
    await runBusy(async () => {
      try {
        await apiJson(`/api/ideation/ideas/${encodeURIComponent(activeIdea.id)}/references/${encodeURIComponent(refId)}`, { method: "DELETE" });
        setActiveIdea((prev) => prev ? { ...prev, references: prev.references.filter((r) => r.id !== refId) } : prev);
        refreshAll();
        toast.success("Reference removed");
      } catch (err) {
        toast.error(errorMessage(err, "Failed to remove reference"));
      }
    });
  }

  async function submitForReview() {
    if (!activeIdea) return;
    // Submit what is on screen, not the last saved version.
    if (isDirty && !(await saveIdea())) return;
    await runBusy(async () => {
      try {
        await apiJson(`/api/ideation/ideas/${encodeURIComponent(activeIdea.id)}/submit`, { method: "POST" });
        toast.success("Idea submitted for review");
        refreshAll();
        setIdeaDialogOpen(false);
      } catch (err) {
        toast.error(errorMessage(err, "Submission blocked"));
      }
    });
  }

  async function reviewIdea(action: "CHANGES_REQUESTED" | "APPROVED" | "REJECTED" | "REOPEN") {
    if (!activeIdea || busyRef.current) return;
    const ok = await confirmAction({
      title: REVIEW_LABEL[action],
      description: reviewComment.trim() ? `Your comment will be sent with it: "${reviewComment.trim()}"` : undefined,
      confirmLabel: action === "APPROVED" ? "Approve" : action === "REJECTED" ? "Reject" : action === "REOPEN" ? "Reopen" : "Request changes",
      destructive: action === "REJECTED",
    });
    if (!ok) return;
    await runBusy(async () => {
      try {
        await apiJson(`/api/ideation/ideas/${encodeURIComponent(activeIdea.id)}/review`, {
          method: "POST",
          body: { action, comment: reviewComment },
        });
        toast.success(`Idea marked ${action.replace(/_/g, " ")}`);
        refreshAll();
        setIdeaDialogOpen(false);
      } catch (err) {
        toast.error(errorMessage(err, "Failed to review idea"));
      }
    });
  }

  async function savePlan() {
    if (clientId === "ALL") {
      toast.error("Select a specific client first to set their monthly content plan");
      return;
    }
    if (!month) {
      toast.error("Pick a month first");
      return;
    }
    await runBusy(async () => {
      try {
        await apiJson("/api/ideation/plans", { method: "POST", body: { clientId, month, targets: planTargets } });
        toast.success("Monthly content targets saved");
        setPlanOpen(false);
        refreshAll();
      } catch (err) {
        toast.error(errorMessage(err, "Failed to save plan"));
      }
    });
  }

  const clientLabel = clientId === "ALL"
    ? "All Clients"
    : (clients.find((c) => c.id === clientId)?.companyName || "Client");
  const mergedTargets = plans.reduce((acc, p) => {
    for (const [k, v] of Object.entries(p.targets || {})) {
      acc[k] = (acc[k] || 0) + (Number(v) || 0);
    }
    return acc;
  }, {} as Record<string, number>);

  const ov: IdeationExportOverview = overview ?? {
    totalPlanned: 0, totalCreated: 0, ideasCompleted: 0, awaitingSubmission: 0,
    awaitingApproval: 0, approved: 0, rejected: 0, changesRequested: 0,
    notStarted: 0, productionReady: 0, withoutReferences: 0, overdueIdeation: 0,
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Lightbulb className="h-6 w-6 text-amber-700 dark:text-amber-400" /> Ideation & Monthly Content Planning
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Dedicated ideation workspace with mandatory reference packs, review gates, and full Excel/PDF reporting.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5 text-xs" onClick={openPlanDialog}>
            <Calendar className="h-3.5 w-3.5" /> Monthly Targets
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-emerald-700 dark:text-emerald-400"
            onClick={() => exportMonthlyIdeationExcel({ clientLabel, month, targets: mergedTargets, overview: ov, ideas })}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Export Excel
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-indigo-600"
            onClick={() => exportMonthlyIdeationPdf({ clientLabel, month, targets: mergedTargets, overview: ov, ideas })}
          >
            <FileText className="h-3.5 w-3.5" /> Export PDF
          </Button>
          {canCreate && (
            <Button
              size="sm"
              className="gap-1.5 text-xs"
              onClick={openNewIdea}
              disabled={clients.length === 0}
              title={clients.length === 0 ? "No client is available to this account, so an idea cannot be saved" : undefined}
            >
              <Plus className="h-3.5 w-3.5" /> New Idea
            </Button>
          )}
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <Label className="text-xs text-muted-foreground">Client</Label>
            <Select value={clientId} onValueChange={setClientId}>
              <SelectTrigger aria-label="Client" className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Clients</SelectItem>
                {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Month</Label>
            <Input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 text-xs mt-1" />
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Content Type</Label>
            <Select value={contentType} onValueChange={setContentType}>
              <SelectTrigger aria-label="Content Type" className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Types</SelectItem>
                {CONTENT_TYPES.map((t) => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Approval Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger aria-label="Approval Status" className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses</SelectItem>
                <SelectItem value="DRAFT">Draft</SelectItem>
                <SelectItem value="SUBMITTED_FOR_REVIEW">Submitted</SelectItem>
                <SelectItem value="CHANGES_REQUESTED">Changes Requested</SelectItem>
                <SelectItem value="RESUBMITTED">Resubmitted</SelectItem>
                <SelectItem value="APPROVED">Approved</SelectItem>
                <SelectItem value="READY_FOR_PRODUCTION">Production Ready</SelectItem>
                <SelectItem value="REJECTED">Rejected</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs text-muted-foreground">Assigned Ideator</Label>
            <Select value={ideatorFilter} onValueChange={setIdeatorFilter}>
              <SelectTrigger aria-label="Assigned Ideator" className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Ideators</SelectItem>
                {users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {(overviewFailed || plansFailed) && (
        <div className="flex items-center gap-2 rounded-md border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {overviewFailed
            ? `The monthly overview could not be loaded (${errorMessage(overviewError, "server error")}); the numbers below may be incomplete.`
            : "The monthly targets could not be loaded; exported targets may be incomplete."}
        </div>
      )}

      {/* Monthly Overview Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        {[
          { label: "Total Planned", val: ov.totalPlanned, tone: "text-foreground" },
          { label: "Production Ready", val: ov.productionReady, tone: "text-emerald-700 dark:text-emerald-400" },
          { label: "Awaiting Approval", val: ov.awaitingApproval, tone: "text-sky-700 dark:text-sky-400" },
          { label: "Changes Req.", val: ov.changesRequested, tone: "text-amber-700 dark:text-amber-400" },
          { label: "No References", val: ov.withoutReferences, tone: "text-rose-700 dark:text-rose-400" },
          { label: "Overdue", val: ov.overdueIdeation, tone: "text-destructive" },
        ].map((m) => (
          <Card key={m.label}>
            <CardContent className="p-3.5">
              <div className={`text-xl font-bold ${m.tone}`}>{m.val}</div>
              <div className="text-xs text-muted-foreground">{m.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Ideas Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Proposed Ideas ({ideas.length})</CardTitle>
          <CardDescription className="text-xs">
            Every idea requires at least one reference link/asset before submission. Approved ideas promote to production tasks without counting as published.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-8 text-center text-xs text-muted-foreground">Loading ideas…</div>
          ) : ideasFailed ? (
            <div className="py-10 text-center space-y-2">
              <AlertTriangle className="h-6 w-6 text-destructive mx-auto" />
              <p className="text-xs font-medium">Could not load ideas</p>
              <p className="text-xs text-muted-foreground">{errorMessage(ideasError, "The server did not respond.")}</p>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => refetchIdeas()}>Try again</Button>
            </div>
          ) : ideas.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              No ideas match the current filters. Click <strong>New Idea</strong> to create one.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="py-2 px-2 text-left">Idea & Client</th>
                    <th className="py-2 px-2 text-left">Format</th>
                    <th className="py-2 px-2 text-left">Date</th>
                    <th className="py-2 px-2 text-left">References</th>
                    <th className="py-2 px-2 text-left">Ideator</th>
                    <th className="py-2 px-2 text-left">Status</th>
                    <th className="py-2 px-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {ideas.map((idea) => (
                    <tr key={idea.id} className="hover:bg-muted/20">
                      <td className="py-2.5 px-2">
                        <div className="font-semibold text-foreground">{idea.title}</div>
                        <div className="text-xs text-muted-foreground">{idea.clientName} {idea.campaignName ? `• ${idea.campaignName}` : ""}</div>
                      </td>
                      <td className="py-2.5 px-2"><Badge variant="outline" className="text-xs">{idea.contentType}</Badge></td>
                      <td className="py-2.5 px-2 font-mono text-xs">{idea.proposedDate || "—"}</td>
                      <td className="py-2.5 px-2">
                        {idea.references.length > 0 ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">{idea.references.length} attached</span>
                        ) : (
                          <span className="text-rose-700 dark:text-rose-400 flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> Missing</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2">{idea.ideatorName}</td>
                      <td className="py-2.5 px-2">
                        <Badge variant={idea.status === "READY_FOR_PRODUCTION" || idea.status === "APPROVED" ? "default" : "secondary"} className="text-xs">
                          {idea.status.replace(/_/g, " ")}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-2 text-right">
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => openEditIdea(idea)}>
                          Open
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Monthly Targets Dialog */}
      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Monthly Content Plan Targets ({month})</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Client: <strong>{clientLabel}</strong>
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {CONTENT_TYPES.map((t) => (
                <div key={t} className="space-y-1">
                  <Label className="text-xs">{t.replace(/_/g, " ")}</Label>
                  <Input aria-label={`${t.replace(/_/g, " ")} target`}
                    type="number"
                    min={0}
                    value={planTargets[t] ?? 0}
                    onChange={(e) => setPlanTargets((p) => ({ ...p, [t]: Number(e.target.value) || 0 }))}
                    className="h-8 text-xs"
                  />
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => setPlanOpen(false)}>Cancel</Button>
              <Button size="sm" disabled={busy || !canCreate} onClick={savePlan}>Save Targets</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Idea Detail / Create Dialog */}
      <Dialog open={ideaDialogOpen} onOpenChange={(open) => { if (!open) void closeIdeaDialog(); }}>
        <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{activeIdea ? `Idea: ${activeIdea.title}` : "Create New Content Idea"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {activeIdea && (activeIdea.reviewerComments || activeIdea.rejectionReason || activeIdea.reopenReason) && (
              <div className="rounded-md border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs space-y-1 whitespace-pre-wrap">
                {activeIdea.reviewerComments && <p><strong>Reviewer comment:</strong> {activeIdea.reviewerComments}</p>}
                {activeIdea.rejectionReason && activeIdea.rejectionReason !== activeIdea.reviewerComments && (
                  <p><strong>Rejection reason:</strong> {activeIdea.rejectionReason}</p>
                )}
                {activeIdea.reopenReason && activeIdea.reopenReason !== activeIdea.reviewerComments && (
                  <p><strong>Reopened because:</strong> {activeIdea.reopenReason}</p>
                )}
              </div>
            )}
            <fieldset disabled={briefLocked} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Client *</Label>
                <select aria-label="Client"
                  disabled={Boolean(activeIdea)}
                  value={form.clientId}
                  onChange={(e) => setForm((p) => ({ ...p, clientId: e.target.value }))}
                  className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
                >
                  <option value="">Select client…</option>
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.companyName}</option>)}
                </select>
              </div>
              <div>
                <Label className="text-xs">Content Type *</Label>
                <select aria-label="Content Type"
                  value={form.contentType}
                  onChange={(e) => setForm((p) => ({ ...p, contentType: e.target.value }))}
                  className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
                >
                  {CONTENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <Label className="text-xs">Proposed Date</Label>
                <Input aria-label="Proposed Date" type="date" value={form.proposedDate} onChange={(e) => setForm((p) => ({ ...p, proposedDate: e.target.value, month: e.target.value.slice(0, 7) || p.month }))} className="h-8 text-xs mt-1" />
              </div>
              <div className="sm:col-span-2">
                <Label className="text-xs">Topic / Idea Title *</Label>
                <Input aria-label="Topic / Idea Title" value={form.title} onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))} placeholder="e.g. Behind-the-scenes packaging reel" className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">Campaign / Pillar</Label>
                <Input aria-label="Campaign / Pillar" value={form.campaignName} onChange={(e) => setForm((p) => ({ ...p, campaignName: e.target.value }))} placeholder="Campaign / Content pillar" className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">Month</Label>
                <Input aria-label="Idea Month" type="month" value={form.month} onChange={(e) => setForm((p) => ({ ...p, month: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">Complexity</Label>
                <select aria-label="Complexity"
                  value={form.complexity}
                  onChange={(e) => setForm((p) => ({ ...p, complexity: e.target.value }))}
                  className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
                >
                  {["LOW", "MEDIUM", "HIGH"].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </fieldset>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Main Concept *</Label>
                <Textarea disabled={briefLocked} aria-label="Main Concept" value={form.mainConcept} onChange={(e) => setForm((p) => ({ ...p, mainConcept: e.target.value }))} className="text-xs h-16 mt-1" />
              </div>
              <div>
                <Label className="text-xs">Creative Direction</Label>
                <Textarea disabled={briefLocked} aria-label="Creative Direction" value={form.creativeDirection} onChange={(e) => setForm((p) => ({ ...p, creativeDirection: e.target.value }))} className="text-xs h-16 mt-1" />
              </div>
              <div>
                <Label className="text-xs">Hook / Opening Line</Label>
                <Input disabled={briefLocked} aria-label="Hook / Opening Line" value={form.hook} onChange={(e) => setForm((p) => ({ ...p, hook: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">CTA</Label>
                <Input disabled={briefLocked} aria-label="CTA" value={form.cta} onChange={(e) => setForm((p) => ({ ...p, cta: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">Content Outline</Label>
                <Textarea disabled={briefLocked} aria-label="Content Outline" value={form.outline} onChange={(e) => setForm((p) => ({ ...p, outline: e.target.value }))} className="text-xs h-14 mt-1" />
              </div>
              <div>
                <Label className="text-xs">Caption Direction & Assets</Label>
                <Textarea disabled={briefLocked} aria-label="Caption Direction & Assets" value={form.captionDirection} onChange={(e) => setForm((p) => ({ ...p, captionDirection: e.target.value }))} className="text-xs h-14 mt-1" />
              </div>
              <div>
                <Label className="text-xs">Assigned Ideator</Label>
                <select aria-label="Assigned Ideator"
                  disabled={Boolean(activeIdea) && !canEdit}
                  value={form.assignedIdeatorId}
                  onChange={(e) => setForm((p) => ({ ...p, assignedIdeatorId: e.target.value }))}
                  className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
                >
                  <option value="">Unassigned</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <Label className="text-xs">Reviewer</Label>
                <select aria-label="Reviewer"
                  disabled={Boolean(activeIdea) && !canEdit}
                  value={form.reviewerId}
                  onChange={(e) => setForm((p) => ({ ...p, reviewerId: e.target.value }))}
                  className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs mt-1"
                >
                  <option value="">Any Authorized Reviewer</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            </div>

            {(activeIdea ? canEdit : canCreate) && (
              <div className="flex justify-end">
                <Button size="sm" disabled={busy} onClick={() => void saveIdea()}>
                  {activeIdea ? "Save Changes" : "Create Draft Idea"}
                </Button>
              </div>
            )}

            {/* Dedicated Idea Reference Pack */}
            {activeIdea && (
              <div className="border-t pt-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wide flex items-center gap-1.5">
                    <Link2 className="h-3.5 w-3.5 text-primary" /> Idea References ({activeIdea.references?.length || 0})
                  </h4>
                  <span className="text-xs text-muted-foreground">Mandatory before submitting for review</span>
                </div>

                <div className="space-y-1.5">
                  {(activeIdea.references || []).map((ref) => (
                    <div key={ref.id} className="flex items-center justify-between gap-2 text-xs border rounded-md px-2.5 py-1.5 bg-muted/20">
                      <div className="truncate flex items-center gap-2">
                        <Badge variant="outline" className="text-xs">{ref.type}</Badge>
                        {ref.url ? (
                          <a href={safeHttpUrl(ref.url) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-primary underline flex items-center gap-1 truncate">
                            {ref.title || ref.url} <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <span>{ref.title || ref.notes}</span>
                        )}
                      </div>
                      <button aria-label="Remove reference" type="button" hidden={briefLocked} onClick={async () => { if (await confirmAction({ title: "Remove this reference?", confirmLabel: "Remove" })) deleteReference(ref.id); }} className="text-muted-foreground hover:text-destructive">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div hidden={briefLocked} className={briefLocked ? "hidden" : "grid grid-cols-1 sm:grid-cols-4 gap-2"}>
                  <select aria-label="Reference type"
                    value={newRef.type}
                    onChange={(e) => setNewRef((p) => ({ ...p, type: e.target.value }))}
                    className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                  >
                    {REF_TYPES.map((rt) => <option key={rt} value={rt}>{rt}</option>)}
                  </select>
                  <Input aria-label="Title / Note" placeholder="Title / Note" value={newRef.title} onChange={(e) => setNewRef((p) => ({ ...p, title: e.target.value }))} className="h-8 text-xs" />
                  <Input aria-label="Reference URL (IG / YT / Pinterest)" placeholder="Reference URL (IG / YT / Pinterest)" value={newRef.url} onChange={(e) => setNewRef((p) => ({ ...p, url: e.target.value }))} className="h-8 text-xs" />
                  <Button type="button" size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={addReference}>
                    + Add Reference
                  </Button>
                </div>

                {/* Workflow Actions */}
                <div className="border-t pt-3 space-y-2.5">
                  {canCreate && ["DRAFT", "CHANGES_REQUESTED"].includes(activeIdea.status) && (
                    <div className="flex justify-end">
                      <Button size="sm" className="gap-1.5 text-xs" disabled={busy} onClick={submitForReview}>
                        <Send className="h-3.5 w-3.5" /> Submit for Review
                      </Button>
                    </div>
                  )}

                  {canApprove && ["SUBMITTED_FOR_REVIEW", "UNDER_REVIEW", "RESUBMITTED", "APPROVED", "READY_FOR_PRODUCTION", "REJECTED"].includes(activeIdea.status) && (
                    <div className="space-y-2">
                      <Textarea aria-label="Reviewer comments / rejection or reopen reason"
                        placeholder="Reviewer comments / rejection or reopen reason..."
                        value={reviewComment}
                        onChange={(e) => setReviewComment(e.target.value)}
                        className="text-xs h-14"
                      />
                      <div className="flex justify-end gap-2">
                        {["APPROVED", "READY_FOR_PRODUCTION", "REJECTED"].includes(activeIdea.status) ? (
                          <Button size="sm" variant="outline" className="text-xs gap-1" disabled={busy || !reviewComment.trim()} title="A reason is required" onClick={() => reviewIdea("REOPEN")}>
                            <RotateCcw className="h-3.5 w-3.5" /> Reopen with Reason
                          </Button>
                        ) : (
                          <>
                            <Button size="sm" variant="outline" className="text-xs text-amber-700 dark:text-amber-400 gap-1" disabled={busy} onClick={() => reviewIdea("CHANGES_REQUESTED")}>
                              <RotateCcw className="h-3.5 w-3.5" /> Request Changes
                            </Button>
                            {isOwnIdea ? (
                              <span className="self-center text-xs text-muted-foreground">Another reviewer must approve or reject your own idea.</span>
                            ) : (
                              <>
                                <Button size="sm" variant="outline" className="text-xs text-destructive gap-1" disabled={busy || !reviewComment.trim()} title={reviewComment.trim() ? undefined : "Write the reason first"} onClick={() => reviewIdea("REJECTED")}>
                                  <XCircle className="h-3.5 w-3.5" /> Reject
                                </Button>
                                <Button size="sm" className="text-xs bg-emerald-700 hover:bg-emerald-800 text-white gap-1" disabled={busy} onClick={() => reviewIdea("APPROVED")}>
                                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve & Send to Production
                                </Button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
