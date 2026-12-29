import { safeHttpUrl } from "@/lib/pdf-utils";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/common/confirm-dialog";
import { ApiError, apiJson, errorMessage } from "@/lib/api-fetch";
import {
  CheckCircle2, XCircle, AlertTriangle, RotateCcw, Paperclip, Clock,
} from "lucide-react";
import { parseClientRevision, isNeedsRevision, formatDateSafe, getStatusConfig, type PostDraft, type PostRecord } from "../content-constants";
import { useClientApprove } from "../use-content-api";
import type { DraftSetField } from "./types";

interface ClientFeedbackPanelProps {
  activePost: PostRecord;
  activeClientName?: string;
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  savePost: (overridePayload?: Partial<PostDraft>) => Promise<boolean>;
  closePanel: () => void;
  /** The server refused because the post changed: load it again. */
  onConflict?: () => void;
}

/** Banner at the top of the drawer: what the client decided about this post (approved / rejected / changes / pending). */
export function ClientFeedbackPanel({
  activePost, activeClientName, draft, setField, canManage, savePost, closePanel, onConflict,
}: ClientFeedbackPanelProps) {
  const confirmAction = useConfirm();
  const clientApprove = useClientApprove();
  const activeClient = { companyName: activeClientName };
  const approvalStatus = activePost.approvalStatus || (draft.status === "ADMIN_APPROVED" ? "APPROVED" : draft.status === "REJECTED" ? "REJECTED" : "PENDING");
  const revision = parseClientRevision(draft.comments, activePost.rejectionNote);
  const isApproved = approvalStatus === "APPROVED";
  const isRejected = !isApproved && approvalStatus === "REJECTED";
  const isNeedsChanges = !isApproved && !isRejected && (isNeedsRevision(draft.needsRevision) || approvalStatus === "NEEDS_CHANGES");
  const rejectedInternally = activePost.internalApprovalStatus === "REJECTED";

  if (isApproved) {
    return (
      <div className="rounded-xl border-2 border-emerald-500/50 bg-emerald-50/80 dark:bg-emerald-950/40 p-4 space-y-3 shadow-xs animated-fade-in">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-700 text-white font-bold shrink-0">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-extrabold text-emerald-950 dark:text-emerald-100 uppercase tracking-wider">
                  ✓ Approved by Client
                </h3>
                <Badge className="bg-emerald-700 text-white text-xs uppercase font-bold px-2 py-0.5">
                  APPROVED
                </Badge>
              </div>
              <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
                Submitted by <span className="font-semibold">{activeClient?.companyName || "Client"}</span>
                {activePost.approvedAt && ` • ${formatDateSafe(activePost.approvedAt, "dd MMM yyyy, hh:mm a")}`}
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white/90 dark:bg-slate-900/90 border border-emerald-200 dark:border-emerald-900/60 rounded-lg p-3 text-xs text-foreground space-y-1">
          <p className="font-bold text-xs text-emerald-800 dark:text-emerald-400 uppercase tracking-wider">Client Action Summary:</p>
          <p className="text-slate-800 dark:text-slate-200">
            This content item was reviewed and approved by <span className="font-semibold">{activeClient?.companyName || "Client"}</span>. It is ready for scheduling or publishing according to plan.
          </p>
        </div>
      </div>
    );
  }

  if (isRejected) {
    return (
      <div className="rounded-xl border-2 border-red-500/50 bg-red-50/80 dark:bg-red-950/40 p-4 space-y-3 shadow-xs animated-fade-in">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-red-600 text-white font-bold shrink-0">
              <XCircle className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-extrabold text-red-950 dark:text-red-100 uppercase tracking-wider">
                  {rejectedInternally ? "✕ Rejected in Internal Review" : "✕ Rejected by Client"}
                </h3>
                <Badge variant="destructive" className="text-xs uppercase font-bold px-2 py-0.5">
                  REJECTED
                </Badge>
              </div>
              <p className="text-xs text-red-800/80 dark:text-red-300/80 mt-0.5">
                Submitted by <span className="font-semibold">{rejectedInternally ? "the agency team" : activeClient?.companyName || "Client"}</span>
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white/90 dark:bg-slate-900/90 border border-red-200 dark:border-red-900/60 rounded-lg p-3.5 text-xs text-foreground space-y-1.5">
          <p className="font-bold text-xs text-red-700 dark:text-red-400 uppercase tracking-wider flex items-center gap-1">
            <AlertTriangle className="h-3.5 w-3.5" /> Exact Rejection Reason:
          </p>
          <p className="whitespace-pre-wrap leading-relaxed text-red-950 dark:text-red-100 font-medium bg-red-50/50 dark:bg-red-950/30 p-2.5 rounded-md border border-red-200/60 dark:border-red-900/40">
            "{activePost.rejectionNote || draft.rejectionNote || "No rejection reason specified."}"
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <p className="text-xs text-red-800 dark:text-red-300 font-medium">
            Update the content to resolve the concerns, then save.
          </p>
          {canManage && <Button
            size="sm"
            variant="outline"
            className="border-red-300 text-red-700 hover:bg-red-100 dark:hover:bg-red-950/40 dark:border-red-800 dark:text-red-300 font-semibold text-xs gap-1.5 shrink-0"
            onClick={() => {
              setField("needsRevision", true);
              setField("status", "SCRIPTING");
              toast.info("Status set to Scripting. Save the post to apply it.");
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Rework Post
          </Button>}
        </div>
      </div>
    );
  }

  if (isNeedsChanges) {
    return (
      <div className="rounded-xl border-2 border-amber-500/50 bg-amber-50/80 dark:bg-amber-950/40 p-4 space-y-3 shadow-xs animated-fade-in">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-700 text-white font-bold shrink-0">
              <RotateCcw className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-extrabold text-amber-950 dark:text-amber-100 uppercase tracking-wider">
                  ⚠ Client Requested Changes
                </h3>
                {revision?.priority && (
                  <Badge className={cn(
                    "text-xs uppercase font-bold px-1.5 py-0",
                    revision.priority === "URGENT"
                      ? "bg-red-600 text-white"
                      : "bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-100"
                  )}>
                    {revision.priority} Priority
                  </Badge>
                )}
              </div>
              <p className="text-xs text-amber-800/80 dark:text-amber-300/80 mt-0.5">
                Submitted by <span className="font-semibold">{activeClient?.companyName || "Client"}</span>
                {revision?.createdAt && ` • ${formatDateSafe(revision.createdAt, "dd MMM yyyy, hh:mm a")}`}
              </p>
            </div>
          </div>

          <Badge variant="outline" className="text-xs border-amber-400 text-amber-900 dark:text-amber-200 bg-amber-100/50 dark:bg-amber-900/40 shrink-0 font-medium">
            {revision?.category || "Revision"}
          </Badge>
        </div>

        {revision?.subject && (
          <div className="text-xs font-bold text-amber-950 dark:text-amber-100 px-1">
            Subject: {revision.subject}
          </div>
        )}

        <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/60 rounded-lg p-3.5 text-xs text-foreground space-y-2">
          <p className="font-bold text-xs text-amber-800 dark:text-amber-400 uppercase tracking-wider">Requested Changes Details:</p>
          <p className="whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200">
            {revision?.description || activePost.rejectionNote || "The client requested changes to this content post."}
          </p>
          {revision?.attachmentUrl && (
            <div className="mt-2 pt-2 border-t border-amber-100 dark:border-amber-900/30 flex items-center gap-1.5 text-primary font-medium">
              <Paperclip className="h-3.5 w-3.5 shrink-0" />
              <a href={safeHttpUrl(revision.attachmentUrl) ?? undefined} target="_blank" rel="noopener noreferrer" className="hover:underline truncate max-w-full">
                View Client Attachment
              </a>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <p className="text-xs text-amber-800 dark:text-amber-300 font-medium">
            Once the changes are made, mark them resolved to send the post back to review.
          </p>
          {canManage && (
            <Button
              size="sm"
              className="bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-xs gap-1.5 shadow-xs shrink-0 btn-micro-anim"
              onClick={async () => {
                if (!(await savePost({ status: "IN_REVIEW", needsRevision: false, approvalStatus: "PENDING" }))) return;
                try {
                  await apiJson(`/api/content/${encodeURIComponent(activePost.id)}/comments/pin`, {
                    method: "POST",
                    body: { comment: "[REVISION RESOLVED] Client revision marked as resolved by agency team." },
                  });
                } catch (err) {
                  toast.error(errorMessage(err, "Resolved, but the note could not be added"));
                  return;
                }
                toast.success("Client revision marked as resolved. The post is in review again.");
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Mark Revision Resolved
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 p-3.5 flex items-center justify-between flex-wrap gap-3 text-xs">
      <div className="flex items-center gap-2.5">
        <Clock className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
        <div>
          <p className="font-bold text-blue-950 dark:text-blue-200">
            {draft.status === "IN_REVIEW" ? "Client Approval Status: Pending Review" : "Not yet with the client"}
          </p>
          <p className="text-xs text-blue-800/80 dark:text-blue-300/80">
            {draft.status === "IN_REVIEW"
              ? `Waiting for ${activeClient?.companyName || "Client"} to review it.`
              : "The client can review it once it is In Review."}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="border-blue-300 text-blue-700 dark:text-blue-300 bg-blue-100/50 dark:bg-blue-900/40 shrink-0 text-xs">
          {getStatusConfig(draft.status).label.toUpperCase()}
        </Badge>
        {canManage && activePost.status === "IN_REVIEW" && (
          <Button
            size="sm"
            className="bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs gap-1.5 shadow-xs shrink-0"
            onClick={async () => {
                      if (clientApprove.isPending) return;
                      const ok = await confirmAction({
                        title: "Approve on the client's behalf?",
                        description: "Records the client approval as given and approves this post. Use it only when the client approved outside the portal.",
                        confirmLabel: "Approve as Client",
                        destructive: false,
                      });
                      if (!ok) return;
                      try {
                        // Right after a save the list row is still the old one; the draft already has the stored version.
                        await clientApprove.mutateAsync({ id: activePost.id, version: draft.version ?? activePost.version });
                        toast.success("Client approval confirmed by manager!");
                        closePanel();
                      } catch (err) {
                        toast.error(errorMessage(err, "Failed to confirm client approval"));
                        if (err instanceof ApiError && err.status === 409) onConflict?.();
                      }
                    }}
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Approve as Client
          </Button>
        )}
      </div>
    </div>
  );
}
