import { safeHttpUrl } from "@/lib/pdf-utils";
import { getAuthToken } from "@/lib/auth-session";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  UploadCloud, Globe, CheckCircle2, AlertTriangle, ShieldCheck, History, MessageSquare, ExternalLink,
} from "lucide-react";

interface CreativeVersionItem {
  id: string;
  versionNumber: number;
  stage: string;
  fileUrl: string;
  fileName?: string | null;
  fileType?: string | null;
  uploadedByName?: string;
  note?: string | null;
  approvalStatus: string;
  isInvalidated: boolean;
  invalidatedReason?: string | null;
  createdAt: string;
  comments: Array<{ id: string; userName: string; comment: string; timestampSec?: number | null; createdAt: string }>;
}

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function DeliveryLifecyclePanel({
  post,
  onUpdated,
}: {
  post: any;
  onUpdated?: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  const [verForm, setVerForm] = useState({ fileUrl: "", fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: "" });
  const [commentDraft, setCommentDraft] = useState<Record<string, { text: string; ts: string }>>({});
  const [uploadForm, setUploadForm] = useState({
    finalFileName: post.finalFileName || "",
    finalFileType: post.finalFileType || "MP4",
    finalFileVersion: post.finalFileVersion || "V1",
    finalStorageLocation: post.finalStorageLocation || post.assetsLink || "",
  });
  const [pubForm, setPubForm] = useState({
    publishedPlatform: post.publishedPlatform || post.platform || "INSTAGRAM",
    publishedAccount: post.publishedAccount || "",
    publishedUrl: post.publishedUrl || "",
    publicationProofUrl: post.publicationProofUrl || "",
  });

  const { data: versions = [], refetch: refetchVersions } = useQuery<CreativeVersionItem[]>({
    queryKey: ["/api/content-posts", post.id, "versions"],
    queryFn: async () => {
      const res = await fetch(`/api/content-posts/${post.id}/versions`, { headers: authHeaders() });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: Boolean(post?.id),
  });

  const refresh = () => {
    refetchVersions();
    qc.invalidateQueries({ queryKey: ["/api/content-posts"] });
    onUpdated?.();
  };

  async function uploadVersion() {
    if (!verForm.fileUrl.trim()) {
      toast.error("File URL is required");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/content-posts/${post.id}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(verForm),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed to upload version");
      const data = await res.json();
      toast.success(
        data.approvalInvalidated
          ? "New version uploaded — previous approval invalidated for re-review"
          : `Uploaded V${data.version.versionNumber}`,
      );
      setVerForm({ fileUrl: "", fileName: "", fileType: "VIDEO/MP4", stage: "REVISED", note: "" });
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Failed to upload version");
    } finally {
      setBusy(false);
    }
  }

  async function addPinnedComment(versionId: string) {
    const draft = commentDraft[versionId];
    if (!draft?.text?.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/content-posts/${post.id}/versions/${versionId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          comment: draft.text.trim(),
          timestampSec: draft.ts ? Number(draft.ts) : undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to add comment");
      setCommentDraft((p) => ({ ...p, [versionId]: { text: "", ts: "" } }));
      refetchVersions();
    } catch {
      toast.error("Failed to post comment");
    } finally {
      setBusy(false);
    }
  }

  async function recordFinalUpload() {
    setBusy(true);
    try {
      const res = await fetch(`/api/content-posts/${post.id}/final-upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(uploadForm),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Final upload failed");
      toast.success("Final asset uploaded — awaiting publishing");
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Failed to record final upload");
    } finally {
      setBusy(false);
    }
  }

  async function submitPublication() {
    setBusy(true);
    try {
      const res = await fetch(`/api/content-posts/${post.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(pubForm),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Publishing blocked");
      toast.success("Published evidence recorded (Employee Reported — awaiting verification)");
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Failed to publish");
    } finally {
      setBusy(false);
    }
  }

  async function verifyPublication() {
    setBusy(true);
    try {
      const res = await fetch(`/api/content-posts/${post.id}/verify-publication`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Verification failed");
      toast.success("Publication verified & deliverable completed!");
      refresh();
    } catch (err: any) {
      toast.error(err?.message || "Failed to verify publication");
    } finally {
      setBusy(false);
    }
  }

  const creativeOk = post.internalApprovalStatus === "APPROVED" || post.approvalStatus === "APPROVED";
  const clientOk = post.clientApprovalStatus === "APPROVED" || post.clientApprovalStatus === "NOT_REQUIRED" || !post.clientApprovalStatus;
  const uploadedOk = post.finalUploadStatus === "UPLOADED";
  const publishedOk = post.publishingStatus === "PUBLISHED";
  const verifiedOk = post.verificationStatus === "SYSTEM_VERIFIED";

  let nextActionText = "Complete creative production & internal review.";
  if (creativeOk && clientOk && !uploadedOk) {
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
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Creative</div>
              <Badge variant={creativeOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-[10px] px-2 py-0.5">
                {(post.internalApprovalStatus || post.approvalStatus || "PENDING").replace(/_/g, " ")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Client</div>
              <Badge variant={clientOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-[10px] px-2 py-0.5">
                {(post.clientApprovalStatus || "NOT_REQUIRED").replace(/_/g, " ")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Final Upload</div>
              <Badge variant={uploadedOk ? "default" : "outline"} className="w-fit max-w-full truncate text-[10px] px-2 py-0.5">
                {(post.finalUploadStatus || "PENDING").replace(/_/g, " ")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1">
              <div className="text-muted-foreground font-medium">Publishing</div>
              <Badge variant={publishedOk ? "default" : "outline"} className="w-fit max-w-full truncate text-[10px] px-2 py-0.5">
                {(post.publishingStatus || "NOT_ASSIGNED").replace(/_/g, " ")}
              </Badge>
            </div>
            <div className="p-2.5 rounded-lg border bg-background min-w-0 flex flex-col gap-1 col-span-2">
              <div className="text-muted-foreground font-medium">Verification</div>
              <Badge variant={verifiedOk ? "default" : "secondary"} className="w-fit max-w-full truncate text-[10px] px-2 py-0.5">
                {(post.verificationStatus || "UNVERIFIED").replace(/_/g, " ")}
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
            <Input
              placeholder="File URL *"
              value={verForm.fileUrl}
              onChange={(e) => setVerForm((p) => ({ ...p, fileUrl: e.target.value }))}
              className="h-8 text-xs w-full"
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                placeholder="Version note (e.g. Revised CTA)"
                value={verForm.note}
                onChange={(e) => setVerForm((p) => ({ ...p, note: e.target.value }))}
                className="h-8 text-xs flex-1"
              />
              <Button size="sm" className="h-8 text-xs gap-1.5 shrink-0" disabled={busy} onClick={uploadVersion}>
                <UploadCloud className="h-3.5 w-3.5" /> Upload New Version
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            {versions.map((v) => (
              <div key={v.id} className="border rounded-lg p-2.5 text-xs space-y-2 bg-muted/20">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-[10px]">V{v.versionNumber}</Badge>
                    <Badge variant={v.isInvalidated ? "destructive" : "secondary"} className="text-[10px]">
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
                  <div className="text-rose-600 flex items-center gap-1 text-[11px]">
                    <AlertTriangle className="h-3 w-3" /> {v.invalidatedReason}
                  </div>
                )}
                {v.comments?.length > 0 && (
                  <div className="pl-2 border-l-2 space-y-1">
                    {v.comments.map((c) => (
                      <div key={c.id} className="text-[11px]">
                        <strong>{c.userName}</strong>{c.timestampSec != null ? ` @${c.timestampSec}s` : ""}: {c.comment}
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <Input
                    placeholder="Time (s)"
                    value={commentDraft[v.id]?.ts || ""}
                    onChange={(e) => setCommentDraft((p) => ({ ...p, [v.id]: { text: p[v.id]?.text || "", ts: e.target.value } }))}
                    className="h-7 w-20 text-[11px]"
                  />
                  <Input
                    placeholder="Add review comment..."
                    value={commentDraft[v.id]?.text || ""}
                    onChange={(e) => setCommentDraft((p) => ({ ...p, [v.id]: { text: e.target.value, ts: p[v.id]?.ts || "" } }))}
                    className="h-7 text-[11px] flex-1"
                  />
                  <Button size="sm" variant="outline" className="h-7 text-[11px] gap-1" disabled={busy} onClick={() => addPinnedComment(v.id)}>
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
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-[11px]">File Name *</Label>
                <Input value={uploadForm.finalFileName} onChange={(e) => setUploadForm((p) => ({ ...p, finalFileName: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-[11px]">File Type / Version *</Label>
                <Input value={uploadForm.finalFileVersion} onChange={(e) => setUploadForm((p) => ({ ...p, finalFileVersion: e.target.value }))} placeholder="V4-FINAL" className="h-8 text-xs mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-[11px]">Storage URL / Drive Location *</Label>
              <Input value={uploadForm.finalStorageLocation} onChange={(e) => setUploadForm((p) => ({ ...p, finalStorageLocation: e.target.value }))} className="h-8 text-xs mt-1" />
            </div>
            <Button size="sm" variant="outline" className="w-full h-8 text-xs" disabled={busy} onClick={recordFinalUpload}>
              Mark Final Asset Uploaded
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs uppercase tracking-wider flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-primary" /> 2. Publish & Live Proof
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-[11px]">Platform *</Label>
                <Input value={pubForm.publishedPlatform} onChange={(e) => setPubForm((p) => ({ ...p, publishedPlatform: e.target.value }))} className="h-8 text-xs mt-1" />
              </div>
              <div>
                <Label className="text-[11px]">Client Account *</Label>
                <Input value={pubForm.publishedAccount} onChange={(e) => setPubForm((p) => ({ ...p, publishedAccount: e.target.value }))} placeholder="@clienthandle" className="h-8 text-xs mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-[11px]">Live Published URL *</Label>
              <Input value={pubForm.publishedUrl} onChange={(e) => setPubForm((p) => ({ ...p, publishedUrl: e.target.value }))} placeholder="https://instagram.com/p/..." className="h-8 text-xs mt-1" />
            </div>
            <div>
              <Label className="text-[11px]">Proof Screenshot URL *</Label>
              <Input value={pubForm.publicationProofUrl} onChange={(e) => setPubForm((p) => ({ ...p, publicationProofUrl: e.target.value }))} placeholder="https://..." className="h-8 text-xs mt-1" />
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="flex-1 h-8 text-xs" disabled={busy} onClick={submitPublication}>
                Submit Live URL
              </Button>
              {publishedOk && !verifiedOk && (
                <Button size="sm" variant="outline" className="h-8 text-xs text-emerald-600 gap-1" disabled={busy} onClick={verifyPublication}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Verify
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
