import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Clock } from "lucide-react";
import { formatDateSafe, getStatusConfig, isNeedsRevision, type PostDraft, type PostRecord } from "../content-constants";

interface Props {
  activePost: PostRecord;
  draft: PostDraft;
  activeClientName?: string;
}

export function ActivityTimeline({ activePost, draft, activeClientName }: Props) {
  const activeClient = { companyName: activeClientName };
  return (
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-primary" /> Content Activity & Approval History
        </Label>
        <div className="relative pl-4 space-y-3 border-l-2 border-muted ml-1 py-1">
          <div className="relative">
            <div className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-blue-500 ring-4 ring-background" />
            <p className="text-xs font-semibold text-foreground">Post Created</p>
            <p className="text-xs text-muted-foreground">
              {activePost.createdAt ? formatDateSafe(activePost.createdAt, "dd MMM yyyy, hh:mm a") : "Initial Draft"}
            </p>
          </div>

          {draft.clientId && (
            <div className="relative">
              <div className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-indigo-500 ring-4 ring-background" />
              <p className="text-xs font-semibold text-foreground">Shared with Client Portal</p>
              <p className="text-xs text-muted-foreground">
                Assigned to {activeClient?.companyName || "Client"}
              </p>
            </div>
          )}

          {Array.isArray(draft.comments) && draft.comments.map((cmt, idx) => {
            const text = cmt?.comment || cmt?.text || "";
            const isRevision = text.includes("[CLIENT REVISION REQUEST");
            const isResolved = text.includes("[REVISION RESOLVED]");
            if (!isRevision && !isResolved) return null;

            return (
              <div key={cmt.id || idx} className="relative">
                <div className={cn(
                  "absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full ring-4 ring-background",
                  isRevision ? "bg-amber-500" : "bg-emerald-500"
                )} />
                <p className={cn("text-xs font-semibold", isRevision ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>
                  {isRevision ? "Client Requested Revision" : "Agency Resolved Revision"}
                </p>
                <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">
                  {text.replace(/^\[CLIENT REVISION REQUEST[^\]]*\]/, "").replace(/^\[REVISION RESOLVED\]/, "").trim()}
                </p>
                {cmt.createdAt && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {formatDateSafe(cmt.createdAt, "dd MMM yyyy, hh:mm a")}
                  </p>
                )}
              </div>
            );
          })}

          {activePost.approvalStatus === "APPROVED" ? (
            <div className="relative">
              <div className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-600 ring-4 ring-background" />
              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400">✓ Approved by Client</p>
              <p className="text-xs text-muted-foreground">
                {activePost.approvedAt ? formatDateSafe(activePost.approvedAt, "dd MMM yyyy, hh:mm a") : "Final Approval Recorded"}
              </p>
            </div>
          ) : activePost.approvalStatus === "REJECTED" ? (
            <div className="relative">
              <div className="absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full bg-red-600 ring-4 ring-background" />
              <p className="text-xs font-bold text-red-600 dark:text-red-400">✕ {activePost.internalApprovalStatus === "REJECTED" ? "Rejected in Internal Review" : "Rejected by Client"}</p>
              <p className="text-xs text-muted-foreground">
                Reason: "{activePost?.rejectionNote || "No reason given"}"
              </p>
            </div>
          ) : (
            <div className="relative">
              <div className={cn("absolute -left-[21px] top-0.5 h-2.5 w-2.5 rounded-full ring-4 ring-background", isNeedsRevision(draft.needsRevision) ? "bg-amber-500" : "bg-blue-500")} />
              <p className="text-xs font-semibold text-foreground">
                Current Status: {getStatusConfig(draft.status).label}
              </p>
              <p className="text-xs text-muted-foreground">
                {isNeedsRevision(draft.needsRevision)
                  ? "Needs Changes (Revision Flag Active)"
                  : draft.status === "PUBLISHED" || draft.status === "POSTED"
                  ? "Published Live"
                  : "Pending Review / Active"}
              </p>
            </div>
          )}
        </div>
      </div>
  );
}
