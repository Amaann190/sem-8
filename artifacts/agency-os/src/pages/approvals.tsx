import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/App";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  CheckCircle2, XCircle, RotateCcw, Clock, ShieldCheck, AlertCircle, User, Calendar,
} from "lucide-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { getListLeaveRequestsQueryKey } from "@workspace/api-client-react";

interface ApprovalItem {
  id: string;
  entityType: string;
  entityId: string;
  title: string;
  requesterId: string;
  requesterName: string;
  approverId?: string | null;
  approverName?: string | null;
  delegatedToId?: string | null;
  delegatedToName?: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CHANGES_REQUESTED" | "CANCELLED";
  decisionComment?: string | null;
  decidedByName?: string | null;
  decidedAt?: string | null;
  dueDate?: string | null;
  version: number;
  createdAt: string;
  /** Server's answer to "may this user decide it": same rules as the decision routes. */
  canDecide?: boolean;
  metadata?: { legacyLeave?: boolean } & Record<string, unknown>;
}

// Only these ever reach the Approval Centre; other items are approved on their own pages.
const ENTITY_TYPES = ["ALL", "IDEATION", "TASK", "LEAVE"];

type Decision = "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";

const DECISION_COPY: Record<Decision, { title: string; confirmLabel: string; destructive: boolean }> = {
  APPROVED: { title: "Approve this request?", confirmLabel: "Approve", destructive: false },
  REJECTED: { title: "Reject this request?", confirmLabel: "Reject", destructive: true },
  CHANGES_REQUESTED: { title: "Ask for changes on this request?", confirmLabel: "Request changes", destructive: false },
};

export default function ApprovalsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const inFlight = useRef(false); // a second click can land before the buttons re-render as disabled
  const [statusFilter, setStatusFilter] = useState("PENDING");
  const [entityFilter, setEntityFilter] = useState("ALL");
  const [comments, setComments] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const { data: approvals = [], isLoading, isError, error, refetch } = useQuery<ApprovalItem[]>({
    queryKey: ["/api/approvals", statusFilter, entityFilter],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ status: statusFilter, entityType: entityFilter });
      return apiJson<ApprovalItem[]>(`/api/approvals?${params.toString()}`, { signal });
    },
  });

  async function handleDecision(item: ApprovalItem, decision: Decision) {
    if (inFlight.current) return;
    const copy = DECISION_COPY[decision];
    const comment = (comments[item.id] || "").trim();
    const ok = await confirmAction({
      title: copy.title,
      description: item.title,
      confirmLabel: copy.confirmLabel,
      destructive: copy.destructive,
    });
    if (!ok || inFlight.current) return;

    inFlight.current = true;
    setSubmittingId(item.id);
    try {
      if (item.metadata?.legacyLeave) {
        const endpoint = decision === "APPROVED" ? "approve" : "reject";
        await apiJson(`/api/leaves/${encodeURIComponent(item.entityId)}/${endpoint}`, { method: "POST", body: endpoint === "reject" && comment ? { reason: comment } : {} });
      } else {
        await apiJson(`/api/approvals/${encodeURIComponent(item.id)}/decide`, {
          method: "POST",
          body: {
            decision,
            comment,
            expectedVersion: item.version,
            idempotencyKey: `${item.id}-${item.version}-${decision}`,
          },
        });
      }
      toast.success(`Request marked ${decision.replace(/_/g, " ")}`);
      setComments((p) => {
        const { [item.id]: _done, ...rest } = p;
        return rest;
      });
      qc.invalidateQueries({ queryKey: ["/api/approvals"] });
      // The decision also changed the leave, task or idea itself.
      qc.invalidateQueries({ queryKey: getListLeaveRequestsQueryKey() });
      qc.invalidateQueries({ queryKey: ["leave-balance"] });
      qc.invalidateQueries({ queryKey: ["/api/tasks"] });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to submit decision"));
      // The item may have been decided by someone else (version mismatch): reload the list.
      qc.invalidateQueries({ queryKey: ["/api/approvals"] });
    } finally {
      inFlight.current = false;
      setSubmittingId(null);
    }
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-primary" /> Approval Centre
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Decisions on leave requests, ideas and tasks in one place.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger aria-label="Filter by status" className="w-40 h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="PENDING">Pending</SelectItem>
              <SelectItem value="APPROVED">Approved</SelectItem>
              <SelectItem value="CHANGES_REQUESTED">Changes Requested</SelectItem>
              <SelectItem value="REJECTED">Rejected</SelectItem>
              <SelectItem value="ALL">All Statuses</SelectItem>
            </SelectContent>
          </Select>

          <Select value={entityFilter} onValueChange={setEntityFilter}>
            <SelectTrigger aria-label="Filter by type" className="w-44 h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENTITY_TYPES.map((et) => (
                <SelectItem key={et} value={et}>
                  {et === "ALL" ? "All Categories" : et.replace(/_/g, " ")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
        </div>
      ) : isError ? (
        <Card className="border-destructive/30">
          <CardContent className="p-10 text-center space-y-2">
            <AlertCircle className="h-8 w-8 text-destructive mx-auto" />
            <div className="text-sm font-medium">Could not load approval requests</div>
            <p className="text-xs text-muted-foreground">{errorMessage(error, "The server did not respond.")}</p>
            <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => refetch()}>Try again</Button>
          </CardContent>
        </Card>
      ) : approvals.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center space-y-2">
            <CheckCircle2 className="h-8 w-8 text-emerald-700 dark:text-emerald-400 mx-auto" />
            <div className="text-sm font-medium">No matching approval items</div>
            <p className="text-xs text-muted-foreground">
              Everything in this queue is caught up.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {approvals.map((item) => {
            const isSelfRequest = item.requesterId === user?.id;
            const isPending = item.status === "PENDING";
            const busy = submittingId === item.id;
            return (
              <Card key={item.id} className="border-border/80">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant="outline" className="text-xs font-mono">
                          {item.entityType}
                        </Badge>
                        <Badge
                          variant={
                            item.status === "APPROVED"
                              ? "default"
                              : item.status === "REJECTED"
                              ? "destructive"
                              : "secondary"
                          }
                          className="text-xs"
                        >
                          {item.status}
                        </Badge>
                        <span className="text-xs text-muted-foreground font-mono">
                          v{item.version}
                        </span>
                      </div>
                      <CardTitle className="text-base">{item.title}</CardTitle>
                      <CardDescription className="text-xs flex items-center gap-4 flex-wrap">
                        <span className="flex items-center gap-1">
                          <User className="h-3 w-3" /> Requested by <strong>{item.requesterName}</strong>
                        </span>
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" /> Approver: <strong>{item.delegatedToName || item.approverName || "Manager"}</strong>
                        </span>
                        {item.dueDate && (
                          <span className="flex items-center gap-1">
                            <Calendar className="h-3 w-3" /> Due: {item.dueDate}
                          </span>
                        )}
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="pt-0 space-y-3">
                  {item.decisionComment && (
                    <div className="text-xs bg-muted/40 border border-border rounded-lg p-2.5">
                      <span className="font-semibold">{item.metadata?.legacyLeave ? "Employee's reason: " : "Note / Reason: "}</span>
                      {item.decisionComment}
                    </div>
                  )}

                  {isPending && (
                    isSelfRequest ? (
                      <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        Self-approval is disabled. Another authorized manager must review this request.
                      </div>
                    ) : !item.canDecide ? (
                      <p className="text-xs text-muted-foreground">Waiting for {item.delegatedToName || item.approverName || "a manager"} to decide.</p>
                    ) : (
                      <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
                        <div className="flex-1">
                          <Textarea aria-label="Optional decision comment or revision reason"
                            value={comments[item.id] ?? ""}
                            onChange={(e) => setComments((p) => ({ ...p, [item.id]: e.target.value }))}
                            placeholder={item.metadata?.legacyLeave ? "Optional reason, sent to the employee if you reject" : "Optional decision comment or revision reason..."}
                            className="text-xs h-16 resize-none"
                          />
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/10 gap-1"
                            disabled={busy || Boolean(item.metadata?.legacyLeave)}
                            onClick={() => handleDecision(item, "CHANGES_REQUESTED")}
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Changes
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs text-destructive border-destructive/30 hover:bg-destructive/10 gap-1"
                            disabled={busy}
                            onClick={() => handleDecision(item, "REJECTED")}
                          >
                            <XCircle className="h-3.5 w-3.5" /> Reject
                          </Button>
                          <Button
                            size="sm"
                            className="text-xs bg-emerald-700 hover:bg-emerald-800 text-white gap-1"
                            disabled={busy}
                            onClick={() => handleDecision(item, "APPROVED")}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                          </Button>
                        </div>
                      </div>
                    )
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
