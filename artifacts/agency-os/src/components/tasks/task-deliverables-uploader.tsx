import { safeHttpUrl } from "@/lib/pdf-utils";
import { useConfirm } from "@/components/common/confirm-dialog";
import React, { useState, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Upload, X, Eye, FileText, Video, Loader2,
  ExternalLink, Download
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle
} from "@/components/ui/dialog";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import type { TaskAttachmentItem } from "./task-types";
import { clickable } from "@/lib/a11y";

export type { TaskAttachmentItem } from "./task-types";

interface TaskDeliverablesUploaderProps {
  taskId?: string | null;
  initialAttachments?: TaskAttachmentItem[];
  deliverableLink?: string;
  onDeliverableLinkChange?: (val: string) => void;
  onAttachmentsChange?: (attachments: TaskAttachmentItem[]) => void;
  readOnly?: boolean;
}

export const isImage = (filename?: string, url?: string): boolean => {
  const str = (filename || url || "").toLowerCase();
  return /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(str) || str.startsWith("data:image");
};

export const isVideo = (filename?: string, url?: string): boolean => {
  const str = (filename || url || "").toLowerCase();
  return /\.(mp4|webm|mov|mkv|ogg)$/.test(str);
};

export function TaskDeliverablesUploader({
  taskId,
  initialAttachments = [],
  deliverableLink = "",
  onDeliverableLinkChange,
  onAttachmentsChange,
  readOnly = false,
}: TaskDeliverablesUploaderProps) {
  const confirmAction = useConfirm();
  const [attachments, setAttachments] = useState<TaskAttachmentItem[]>(initialAttachments);
  const [isUploading, setIsUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<TaskAttachmentItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestAttachments = useRef(attachments);
  latestAttachments.current = attachments;

  // Sync when the parent's list really changes (a new array every render must not reset local state).
  const initialSignature = initialAttachments.map((a) => a.id).join(",");
  React.useEffect(() => {
    setAttachments(initialAttachments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSignature]);

  /**
   * Upload one file and attach it to the task in one request. The server checks the task first and removes the stored
   * file again if saving the attachment fails, so a failure never leaves an orphan file behind (FG-24).
   * Throws with the server's message.
   */
  const uploadAndLink = async (file: File, id: string): Promise<TaskAttachmentItem> => {
    const formData = new FormData();
    formData.append("file", file);
    const query = new URLSearchParams({ entityType: "task", entityId: id });
    const saved = await apiJson<{ id: string; filename?: string; url?: string; createdAt?: string }>(
      `/api/attachments/upload?${query.toString()}`,
      { method: "POST", body: formData },
    );
    if (!saved?.id || !saved.url) throw new Error(`Upload of ${file.name} returned no file address`);
    return {
      id: saved.id,
      filename: saved.filename || file.name,
      url: saved.url,
      createdAt: saved.createdAt,
    };
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0 || isUploading) return;
    if (!taskId) {
      toast.error("Please save the task before uploading files");
      return;
    }

    setIsUploading(true);
    // Keep going after a failure: every file that did save stays visible and is reported to the parent, and the
    // user is told exactly which ones to retry (so a retry does not duplicate the ones that worked).
    const saved: TaskAttachmentItem[] = [];
    const failed: string[] = [];
    let firstError = "";
    for (const file of files) {
      try {
        saved.push(await uploadAndLink(file, taskId));
      } catch (err) {
        failed.push(file.name);
        if (!firstError) firstError = errorMessage(err, `Failed to upload ${file.name}`);
      }
    }

    if (saved.length > 0) {
      const next = [...latestAttachments.current, ...saved];
      setAttachments(next);
      onAttachmentsChange?.(next);
    }
    if (failed.length === 0) {
      toast.success(`${saved.length} file${saved.length > 1 ? "s" : ""} uploaded successfully!`);
    } else if (saved.length === 0) {
      toast.error(failed.length === 1 ? firstError : `Could not upload ${failed.join(", ")}: ${firstError}`);
    } else {
      toast.error(`${saved.length} of ${files.length} files uploaded. Failed: ${failed.join(", ")} (${firstError})`);
    }
    setIsUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleDeleteAttachment = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await apiJson(`/api/attachments/${id}`, { method: "DELETE" });
      const updated = attachments.filter((a) => a.id !== id);
      setAttachments(updated);
      onAttachmentsChange?.(updated);
      toast.success("Attachment removed");
    } catch (err) {
      toast.error(errorMessage(err, "Failed to delete attachment"));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-3.5 p-3.5 rounded-xl border border-border/70 bg-muted/20">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Label className="text-xs font-bold text-foreground flex items-center gap-1.5">
            <Upload className="h-3.5 w-3.5 text-primary" /> Upload Work / Deliverables
          </Label>
          <Badge variant="outline" className="text-xs font-medium text-muted-foreground border-border/60">
            Optional
          </Badge>
        </div>
        {!readOnly && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isUploading || !taskId}
            onClick={() => fileInputRef.current?.click()}
            className="h-7 text-xs px-2.5 gap-1.5 font-semibold text-primary hover:text-primary hover:bg-primary/10 border-primary/30"
          >
            {isUploading ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" /> Uploading…
              </>
            ) : (
              <>
                <Upload className="h-3 w-3" /> Select Graphic / File
              </>
            )}
          </Button>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,video/*,application/pdf"
          className="hidden"
          onChange={handleFileSelect}
        />
      </div>

      <p className="text-xs text-muted-foreground">
        Graphic designers & content creators can upload post images, reels, or design drafts. Uploading is optional — you can also share a link below.
      </p>

      {/* Deliverable Link Input */}
      {onDeliverableLinkChange && (
        <div className="space-y-1">
          <Label className="text-xs font-semibold text-muted-foreground">
            Design Link / Google Drive / Figma / Canva (Optional)
          </Label>
          <div className="flex items-center gap-2">
            <Input aria-label="Design Link / Google Drive / Figma / Canva (Optional)"
              value={deliverableLink}
              onChange={(e) => onDeliverableLinkChange(e.target.value)}
              placeholder="https://drive.google.com/… or https://figma.com/…"
              disabled={readOnly}
              className="text-xs h-8 bg-background"
            />
            {deliverableLink && (deliverableLink.startsWith("http://") || deliverableLink.startsWith("https://")) && (
              <Button aria-label="Open link in new tab"
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs gap-1 shrink-0 text-primary hover:bg-primary/10"
                onClick={() => window.open(safeHttpUrl(deliverableLink) ?? "about:blank", "_blank", "noopener,noreferrer")}
                title="Open link in new tab"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Uploaded Files Grid */}
      {attachments.length > 0 && (
        <div className="space-y-2 pt-1 border-t border-border/40">
          <span className="text-xs font-bold text-foreground">
            Attached Work ({attachments.length}):
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {attachments.map((att) => {
              const imageFile = isImage(att.filename, att.url);
              const videoFile = isVideo(att.filename, att.url);
              return (
                <div
                  key={att.id}
                  className="group relative rounded-lg border border-border/60 bg-background overflow-hidden p-1.5 flex flex-col justify-between hover:border-primary/50 transition-all shadow-2xs"
                >
                  {/* Thumbnail / Media Preview */}
                  <div
                    className="relative w-full aspect-video rounded bg-muted/30 overflow-hidden flex items-center justify-center cursor-pointer"
                    {...clickable(() => setPreviewItem(att))}
                  >
                    {imageFile ? (
                      <img
                        src={att.url}
                        alt={att.filename}
                        className="w-full h-full object-cover transition-transform group-hover:scale-105"
                      />
                    ) : videoFile ? (
                      <div className="flex flex-col items-center text-muted-foreground gap-1">
                        <Video className="h-6 w-6 text-primary" />
                        <span className="text-xs font-semibold">Video</span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center text-muted-foreground gap-1">
                        <FileText className="h-6 w-6 text-primary" />
                        <span className="text-xs font-semibold">Document</span>
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 transition-opacity flex items-center justify-center gap-1.5">
                      <Button aria-label="Preview artwork"
                        type="button"
                        size="icon"
                        variant="secondary"
                        className="h-6 w-6 rounded-full bg-white/90 text-black shadow-xs hover:bg-white"
                        title="Preview artwork"
                      >
                        <Eye className="h-3 w-3" />
                      </Button>
                      <a
                        href={safeHttpUrl(att.url) ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        download={att.filename}
                        onClick={(e) => e.stopPropagation()}
                        className="h-6 w-6 rounded-full bg-white/90 text-black flex items-center justify-center hover:bg-white shadow-xs"
                        title="Download file"
                      >
                        <Download className="h-3 w-3" />
                      </a>
                    </div>
                  </div>

                  {/* File name & delete */}
                  <div className="mt-1 flex items-center justify-between gap-1">
                    <span className="text-xs font-medium text-foreground truncate" title={att.filename}>
                      {att.filename}
                    </span>
                    {!readOnly && (
                      <button aria-label="Delete attachment"
                        type="button"
                        onClick={async () => { if (await confirmAction({ title: "Remove this attachment?", confirmLabel: "Remove" })) handleDeleteAttachment(att.id); }}
                        disabled={deletingId === att.id}
                        className="text-muted-foreground hover:text-rose-500 p-0.5 rounded transition-colors disabled:opacity-50"
                        title="Delete attachment"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Lightbox / Preview Modal for Design Quality Inspection */}
      <Dialog open={!!previewItem} onOpenChange={(open) => !open && setPreviewItem(null)}>
        <DialogContent className="max-w-3xl max-h-[90dvh] overflow-hidden flex flex-col p-4">
          <DialogHeader className="pb-2 border-b border-border/40">
            <DialogTitle className="text-sm font-bold truncate flex items-center justify-between pr-6">
              <span>{previewItem?.filename}</span>
              <a
                href={safeHttpUrl(previewItem?.url) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
              >
                Open Full <ExternalLink className="h-3 w-3" />
              </a>
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-auto flex items-center justify-center p-2 bg-muted/10 rounded-lg">
            {previewItem && isImage(previewItem.filename, previewItem.url) ? (
              <img
                src={previewItem.url}
                alt={previewItem.filename}
                className="max-h-[70dvh] w-auto max-w-full rounded object-contain shadow-md"
              />
            ) : previewItem && isVideo(previewItem.filename, previewItem.url) ? (
              <video
                src={previewItem.url}
                controls
                className="max-h-[70dvh] w-full rounded shadow-md"
              />
            ) : (
              <div className="text-center p-8 space-y-3">
                <FileText className="h-12 w-12 text-primary mx-auto" />
                <p className="text-sm font-semibold">{previewItem?.filename}</p>
                <Button
                  onClick={() => window.open(safeHttpUrl(previewItem?.url) ?? "about:blank", "_blank", "noopener,noreferrer")}
                  size="sm"
                  className="gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" /> View / Download Document
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

