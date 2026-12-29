import { safeHttpUrl } from "@/lib/pdf-utils";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  UploadCloud, Globe, CheckCircle2, AlertTriangle, ShieldCheck, History, MessageSquare, ExternalLink,
} from "lucide-react";
import { useConfirm } from "@/components/common/confirm-dialog";
import { errorMessage } from "@/lib/api-fetch";
import type { PostRecord } from "./content-constants";
import {
  useLifecycleActions, usePostLifecycle, usePostVersions, type PostLifecycle,
} from "./use-content-api";
import { creativeGate, editWithdrawsApproval, evidenceGate, finalUploadGate, type Gate } from "./post-moves";

const UNKNOWN = "NOT LOADED";

const LINK_HELP = "must be a full link that starts with https://";
/** What the server accepts as a link: a web address or a file uploaded here. */
const isLink = (value: string) => {
  const link = value.trim();
  return link.startsWith("/") ? /^\/api(\/v1)?\/uploads\/[\w.-]+$/.test(link) : safeHttpUrl(link) !== null;
};

/** Why the action above it is not available. */
function GateNote({ gate }: { gate: Gate }) {
  return gate.ok ? null : <p className="text-xs text-muted-foreground">{gate.reason}</p>;
}

export function DeliveryLifecyclePanel({
  post,
  onUpdated,
}: {
  post: PostRecord & PostLifecycle;
  onUpdated?: (row?: PostLifecycle) => void;
}) {
  const confirmAction = useConfirm();
  const { lifecycle, known, applyUpdate } = usePostLifecycle(post);
  const versionsQuery = usePostVersions(post.id);
  const versions = versionsQuery.data ?? [];

  const refresh = (row?: PostLifecycle) => {
    if (row) applyUpdate(row);
    versionsQuery.refetch();
    onUpdated?.(row);
  };
  const actions = useLifecycleActions(post.id, refresh);
  const busy =
    actions.uploadVersion.isPending || actions.addComment.isPending || actions.finalUpload.isPending ||
    actions.publish.isPending || actions.verify.isPending;

  const [verForm, setVerForm] = useState({ fileUrl: "", fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: "" });
  const [commentDraft, setCommentDraft] = useState<Record<string, { text: string; ts: string }>>({});
  const [uploadForm, setUploadForm] = useState({
    finalFileName: lifecycle.finalFileName || "",
    finalFileType: lifecycle.finalFileType || "MP4",
    finalFileVersion: lifecycle.finalFileVersion || "V1",
    finalStorageLocation: lifecycle.finalStorageLocation || lifecycle.assetsLink || "",
  });
  const [pubForm, setPubForm] = useState({
    publishedPlatform: lifecycle.publishedPlatform || lifecycle.platform || "INSTAGRAM",
    publishedAccount: lifecycle.publishedAccount || "",
    publishedUrl: lifecycle.publishedUrl || "",
    publicationProofUrl: lifecycle.publicationProofUrl || "",
  });

  // The lifecycle fields can arrive after the forms were created (fetched row): fill what the user has not typed yet.
  const hydrated = useRef(false);
  useEffect(() => {
    if (!known || hydrated.current) return;
    hydrated.current = true;
    setUploadForm((f) => ({
      finalFileName: f.finalFileName || lifecycle.finalFileName || "",
      finalFileType: lifecycle.finalFileType || f.finalFileType,
      finalFileVersion: lifecycle.finalFileVersion || f.finalFileVersion,
      finalStorageLocation: f.finalStorageLocation || lifecycle.finalStorageLocation || "",
    }));
    setPubForm((f) => ({
      publishedPlatform: lifecycle.publishedPlatform || f.publishedPlatform,
      publishedAccount: f.publishedAccount || lifecycle.publishedAccount || "",
      publishedUrl: f.publishedUrl || lifecycle.publishedUrl || "",
      publicationProofUrl: f.publicationProofUrl || lifecycle.publicationProofUrl || "",
    }));
  }, [known, lifecycle]);

  async function uploadVersion() {
    if (!verForm.fileUrl.trim()) {
      toast.error("File URL is required");
      return;
    }
    if (!safeHttpUrl(verForm.fileUrl)) {
      toast.error("File URL must be an http(s) link");
      return;
    }
    try {
      const data = await actions.uploadVersion.mutateAsync(verForm);
      toast.success(
        data.approvalInvalidated
          ? "New version uploaded — previous approval invalidated for re-review"
          : `Uploaded V${data.version.versionNumber}`,
      );
      setVerForm({ fileUrl: "", fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: "" });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to upload version"));
    }
  }

  async function addPinnedComment(versionId: string) {
    const draft = commentDraft[versionId];
    if (!draft?.text?.trim()) return;
    const ts = draft.ts.trim() === "" ? undefined : Number(draft.ts);
    if (ts !== undefined && !Number.isFinite(ts)) {
      toast.error("Time must be a number of seconds");
      return;
    }
    try {
      await actions.addComment.mutateAsync({ versionId, comment: draft.text.trim(), timestampSec: ts });
      setCommentDraft((p) => ({ ...p, [versionId]: { text: "", ts: "" } }));
    } catch (err) {
      toast.error(errorMessage(err, "Failed to post comment"));
    }
  }

  async function recordFinalUpload() {
    const missing = (Object.entries(uploadForm) as Array<[string, string]>).filter(([, v]) => !v.trim());
    if (missing.length > 0) {
      toast.error("File name, type, version and link are all required");
      return;
    }
    const location = uploadForm.finalStorageLocation.trim();
    const ownFiles = [lifecycle.assetsLink, ...(post.mediaFiles ?? []), ...(post.mediaUrls ?? [])];
    if (!isLink(location) && !ownFiles.includes(location)) {
      toast.error(`The link to the final file ${LINK_HELP}`);
      return;
    }
    try {
      const row = await actions.finalUpload.mutateAsync(uploadForm);
      if (row.status === "IN_REVIEW") toast.info("Final asset recorded. It differs from the approved creative, so the post is back in review.");
      else toast.success("Final asset uploaded — awaiting publishing");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to record final upload"));
    }
  }

  async function submitPublication() {
    if (!pubForm.publishedPlatform.trim() || !pubForm.publishedAccount.trim() || !pubForm.publishedUrl.trim() || !pubForm.publicationProofUrl.trim()) {
      toast.error("Platform, client account, live URL and proof URL are all required");
      return;
    }
    if (!isLink(pubForm.publishedUrl) || !isLink(pubForm.publicationProofUrl)) {
      toast.error(`The ${isLink(pubForm.publishedUrl) ? "proof screenshot" : "live post"} link ${LINK_HELP}`);
      return;
    }
    try {
      await actions.publish.mutateAsync(pubForm);
      toast.success("Published evidence recorded (Employee Reported — awaiting verification)");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to publish"));
    }
  }

  async function verifyPublication() {
    const ok = await confirmAction({
      title: "Verify this publication?",
      description: "Confirms the live URL and proof are genuine and marks the deliverable as completed.",
      confirmLabel: "Verify",
      destructive: false,
    });
    if (!ok) return;
    try {
      await actions.verify.mutateAsync();
      toast.success("Publication verified & deliverable completed!");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to verify publication"));
    }
  }

  const lc = lifecycle;
  const versionGate = creativeGate(lc);
  const uploadGate = finalUploadGate(lc);
  const publishingGate = evidenceGate(lc);
  const isLive = lc.status === "PUBLISHED" || lc.status === "POSTED";
  const creativeOk = lc.internalApprovalStatus === "APPROVED" || lc.approvalStatus === "APPROVED";
  const clientOk = lc.clientApprovalStatus === "APPROVED" || lc.clientApprovalStatus === "NOT_REQUIRED" || !lc.clientApprovalStatus;
  const uploadedOk = lc.finalUploadStatus === "UPLOADED";
  const publishedOk = lc.publishingStatus === "PUBLISHED";
  const verifiedOk = lc.verificationStatus === "SYSTEM_VERIFIED";
  const label = (v: string | null | undefined, fallback: string) => (known ? (v || fallback) : UNKNOWN).replace(/_/g, " ");

  let nextActionText = "Complete creative production & internal review.";
  if (!known) {
    nextActionText = "Delivery status could not be loaded for this post; the actions below still work and update the badges.";
  } else if (creativeOk && clientOk && !uploadedOk) {
    nextActionText = "APPROVED — AWAITING UPLOAD: Publisher/Editor must upload final asset.";
  } else if (uploadedOk && !publishedOk) {
    nextActionText = "UPLOADED — AWAITING PUBLICATION: Publisher must post and submit live URL + proof.";
  } else if (publishedOk && !verifiedOk) {
    nextActionText = "PUBLISHED (EMPLOYEE REPORTED) — Awaiting manager verification of live URL.";
  } else if (verifiedOk) {
    nextActionText = "VERIFIED & COMPLETED: Live URL and publication proof confirmed.";
  }

  return (
    <div className="space-y-4">
      {/* 5 Independent Delivery Truth Statuses */}
      <Card className="border-primary/20 bg-primary/5">
        <CardHeader className="pb-2">
          <CardTitle className="text-xs uppercase tracking-wider text-primary flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4" /> Delivery Truth Status
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Creative</div>
              <Badge variant={creativeOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-xs px-2 py-0.5">
                {label(lc.internalApprovalStatus || lc.approvalStatus, "PENDING")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Client</div>
              <Badge variant={clientOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-xs px-2 py-0.5">
                {label(lc.clientApprovalStatus, "NOT_REQUIRED")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Final Upload</div>
              <Badge variant={uploadedOk ? "default" : "outline"} className="w-fit max-w-full truncate text-xs px-2 py-0.5">
                {label(lc.finalUploadStatus, "PENDING")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Publishing</div>
              <Badge variant={publishedOk ? "default" : "outline"} className="w-fit max-w-full truncate text-xs px-2 py-0.5">
                {label(lc.publishingStatus, "NOT_ASSIGNED")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1 sm:col-span-2">
              <div className="text-muted-foreground font-medium">Verification</div>
              <Badge variant={verifiedOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-xs px-2 py-0.5">
                {label(lc.verificationStatus, "UNVERIFIED")}
              </Badge>
            </div>
          </div>
          <div className="text-xs font-medium text-foreground bg-background border rounded-md px-3 py-2">
            Next Action: {nextActionText}
          </div>
        </CardContent>
      </Card>

      {/* Creative File Versions (Never overwrites prior versions; invalidates approval on change) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs uppercase tracking-wider flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 text-primary" /> Creative Versions ({versions.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-2">
            <Input aria-label="File URL *"
              placeholder="File URL *"
              value={verForm.fileUrl}
              onChange={(e) => setVerForm((p) => ({ ...p, fileUrl: e.target.value }))}
              className="h-8 text-xs w-full"
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <Input aria-label="Version note"
                placeholder="Version note (e.g. Revised CTA)"
                value={verForm.note}
                onChange={(e) => setVerForm((p) => ({ ...p, note: e.target.value }))}
                className="h-8 text-xs flex-1"
              />
              <Button size="sm" className="h-8 text-xs gap-1.5 shrink-0" disabled={busy || !versionGate.ok} onClick={uploadVersion}>
                <UploadCloud className="h-3.5 w-3.5" /> Upload New Version
              </Button>
            </div>
            <GateNote gate={versionGate} />
            {versionGate.ok && editWithdrawsApproval(lc) && (
              <p className="text-xs text-muted-foreground">A new version sends this post back to review.</p>
            )}
          </div>

          <div className="space-y-2">
            {versions.map((v) => (
              <div key={v.id} className="border rounded-lg p-2.5 text-xs space-y-2 bg-muted/20">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-xs">V{v.versionNumber}</Badge>
                    <Badge variant={v.isInvalidated ? "destructive" : "secondary"} className="text-xs">
                      {v.isInvalidated ? "INVALIDATED" : v.approvalStatus}
                    </Badge>
                    <span className="text-muted-foreground">by {v.uploadedByName}</span>
                  </div>
                  <a href={safeHttpUrl(v.fileUrl) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-primary underline flex items-center gap-1">
                    Open Asset <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                {v.note && <div className="text-muted-foreground">{v.note}</div>}
                {v.invalidatedReason && (
                  <div className="text-rose-700 dark:text-rose-400 flex items-center gap-1 text-xs">
                    <AlertTriangle className="h-3 w-3" /> {v.invalidatedReason}
                  </div>
                )}
                {v.comments?.length > 0 && (
                  <div className="pl-2 border-l-2 space-y-1">
                    {v.comments.map((c) => (
                      <div key={c.id} className="text-xs">
                        <strong>{c.userName}</strong>{c.timestampSec != null ? ` @${c.timestampSec}s` : ""}: {c.comment}
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <Input aria-label="Time (s)"
                    placeholder="Time (s)"
                    value={commentDraft[v.id]?.ts || ""}
                    onChange={(e) => setCommentDraft((p) => ({ ...p, [v.id]: { text: p[v.id]?.text || "", ts: e.target.value } }))}
                    className="h-7 w-20 text-xs"
                  />
                  <Input aria-label="Add review comment"
                    placeholder="Add review comment..."
                    value={commentDraft[v.id]?.text || ""}
                    onChange={(e) => setCommentDraft((p) => ({ ...p, [v.id]: { text: e.target.value, ts: p[v.id]?.ts || "" } }))}
                    className="h-7 text-xs flex-1"
                  />
                  <Button size="sm" variant="outline" className="h-7 text-xs gap-1" disabled={busy} onClick={() => addPinnedComment(v.id)}>
                    <MessageSquare className="h-3 w-3" /> Pin
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Final Asset Upload & Publication Evidence */}
      <div className="grid grid-cols-1 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs uppercase tracking-wider">1. Final Asset Upload</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">File Name *</Label>
                <Input aria-label="File Name" value={uploadForm.finalFileName} onChange={(e) => setUploadForm((p) => ({ ...p, finalFileName: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">File Type / Version *</Label>
                <Input aria-label="File Type / Version" value={uploadForm.finalFileVersion} onChange={(e) => setUploadForm((p) => ({ ...p, finalFileVersion: e.target.value }))} placeholder="V4-FINAL" className="h-8 text-xs mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Link to the Final File *</Label>
              <Input aria-label="Link to the Final File" placeholder="https://drive.google.com/…" value={uploadForm.finalStorageLocation} onChange={(e) => setUploadForm((p) => ({ ...p, finalStorageLocation: e.target.value }))} className="h-8 text-xs mt-1" />
            </div>
            <Button size="sm" variant="outline" className="w-full h-8 text-xs" disabled={busy || !uploadGate.ok} onClick={recordFinalUpload}>
              Mark Final Asset Uploaded
            </Button>
            <GateNote gate={uploadGate} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs uppercase tracking-wider flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-primary" /> 2. Publish & Live Proof
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Platform *</Label>
                <Input aria-label="Platform" value={pubForm.publishedPlatform} onChange={(e) => setPubForm((p) => ({ ...p, publishedPlatform: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-xs">Client Account *</Label>
                <Input aria-label="Client Account" value={pubForm.publishedAccount} onChange={(e) => setPubForm((p) => ({ ...p, publishedAccount: e.target.value }))} placeholder="@clienthandle" className="h-8 text-xs mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Live Published URL *</Label>
              <Input aria-label="Live Published URL" value={pubForm.publishedUrl} onChange={(e) => setPubForm((p) => ({ ...p, publishedUrl: e.target.value }))} placeholder="https://instagram.com/p/..." className="h-8 text-xs mt-1" />
            </div>
            <div>
              <Label className="text-xs">Proof Screenshot URL *</Label>
              <Input aria-label="Proof Screenshot URL" value={pubForm.publicationProofUrl} onChange={(e) => setPubForm((p) => ({ ...p, publicationProofUrl: e.target.value }))} placeholder="https://..." className="h-8 text-xs mt-1" />
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="flex-1 h-8 text-xs" disabled={busy || !publishingGate.ok} onClick={submitPublication}>
                {isLive ? "Update Live URL & Proof" : "Submit Live URL"}
              </Button>
              {isLive && lc.publishedUrl && publishedOk && !verifiedOk && (
                <Button size="sm" variant="outline" className="h-8 text-xs text-emerald-700 dark:text-emerald-400 gap-1" disabled={busy} onClick={verifyPublication}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Verify
                </Button>
              )}
            </div>
            <GateNote gate={publishingGate} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
