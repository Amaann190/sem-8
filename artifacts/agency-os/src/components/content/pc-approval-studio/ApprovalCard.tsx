import { AlertTriangle, Check, CheckCircle2, Clock, Share2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useStudio } from "./studio-context";
import { approvalGate, isApprovalDue, isOverdueApproval } from "./studio-logic";

/**
 * The two-step approval card (manager first, then client). Approve buttons only work for posts that are In
 * Review; "Copy Client Link" only copies the client's existing share link and never approves anything.
 */
export function ApprovalCard() {
  const { activePost, isManagerOrAdmin, isSubmitting, actions } = useStudio();
  if (!activePost) return null;
  const gate = approvalGate(activePost);

  return (
    <div className="space-y-2 p-3 rounded-xl border bg-muted/30">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
          2-STEP APPROVAL WORKFLOW
        </span>
        <Badge variant="outline" className="text-xs font-semibold">
          {activePost.approvalStatus === "APPROVED"
            ? "Fully Approved"
            : activePost.internalApprovalStatus === "APPROVED"
            ? "Awaiting Client"
            : "Manager Review Required"}
        </Badge>
      </div>

      {isOverdueApproval(activePost) ? (
        <div className="p-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-800 dark:text-rose-200 text-xs font-medium flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-xs">⚠️ Scheduled Date Passed / Overdue</p>
            <p className="text-xs opacity-90">This post was scheduled for the past and still requires approval.</p>
          </div>
        </div>
      ) : isApprovalDue(activePost) ? (
        <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs font-medium flex items-start gap-2">
          <Clock className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-xs">⏰ Scheduled in 1-2 Days</p>
            <p className="text-xs opacity-90">Manager internal approval must be completed before sharing with client.</p>
          </div>
        </div>
      ) : null}

      {/* Step 1: Manager Internal Approval */}
      <div className="p-2.5 rounded-lg border bg-card space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-bold flex items-center gap-1.5">
            <span className="h-4 w-4 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-bold">1</span>
            Manager Approval (Internal)
          </span>
          {activePost.internalApprovalStatus === "APPROVED" ? (
            <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 text-xs font-bold">
              ✓ Approved
            </Badge>
          ) : (
            <Badge variant="outline" className="text-amber-700 dark:text-amber-400 border-amber-300 text-xs">
              Pending Manager
            </Badge>
          )}
        </div>

        {activePost.internalApprovalStatus === "APPROVED" ? (
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>Internally approved by manager. Ready for client.</span>
          </p>
        ) : !isManagerOrAdmin ? (
          <div className="p-2 rounded bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300 font-medium flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
            <span>Manager review required. Only managers and admins can approve content.</span>
          </div>
        ) : !gate.ok ? (
          <p className="text-xs text-muted-foreground flex items-start gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
            <span>{gate.reason}</span>
          </p>
        ) : ( <Button size="sm" onClick={actions.approveInternally} disabled={isSubmitting}
            className="w-full h-8 text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs"
          >
            <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Step 1: Approve as Manager
          </Button>
        )}
      </div>

      {/* Step 2: Client Approval */}
      <div className={cn("p-2.5 rounded-lg border bg-card space-y-1.5")}>
        <div className="flex items-center justify-between text-xs">
          <span className="font-bold flex items-center gap-1.5">
            <span className="h-4 w-4 rounded-full bg-blue-500/10 text-blue-700 dark:text-blue-300 flex items-center justify-center text-xs font-bold">2</span>
            Client Approval & Scheduling
          </span>
          {activePost.approvalStatus === "APPROVED" ? (
            <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30 text-xs font-bold">
              ✓ Client Approved
            </Badge>
          ) : (
            <Badge variant="outline" className="text-xs text-blue-700 dark:text-blue-300 bg-blue-500/10 border-blue-500/30 font-medium">
              {activePost.internalApprovalStatus === "APPROVED" ? "Awaiting Client" : "Manager Approval Ready"}
            </Badge>
          )}
        </div>

        {activePost.approvalStatus === "APPROVED" ? (
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>{activePost.status === "SCHEDULED" ? "Approved by the client. The post is scheduled." : "Approved by the client."}</span>
          </p>
        ) : !isManagerOrAdmin ? (
          <div className="p-2 rounded bg-muted text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <span>🔒 Content approval can only be done by a manager or administrator.</span>
          </div>
        ) : (
          <div className="space-y-1.5 pt-0.5">
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                size="sm"
                variant="outline"
                onClick={actions.copyClientLink}
                disabled={isSubmitting}
                className="h-8 text-xs font-semibold border-primary/30 text-primary hover:bg-primary/5"
              >
                <Share2 className="h-3 w-3 mr-1" /> Copy Client Link
              </Button>
              <Button
                size="sm"
                onClick={actions.approveClient} disabled={isSubmitting || !gate.ok}
                className="h-8 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
              >
                <Check className="h-3 w-3 mr-1" /> Approve as Client
              </Button>
            </div>
            {!gate.ok ? (
            <p className="text-xs text-muted-foreground italic">{gate.reason}</p>
          ) : activePost.internalApprovalStatus !== "APPROVED" ? (
            <p className="text-xs text-muted-foreground italic">
              💡 Tip: Clicking 'Approve as Client' confirms both manager & client approval in one step.
            </p>
          ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
