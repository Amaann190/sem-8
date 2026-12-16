import { Download, ExternalLink, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { safeHttpUrl } from "@/lib/pdf-utils";
import type { DashboardAttachment } from "../dashboard-types";

export function isImageFile(filename?: string | null, url?: string | null): boolean {
  const str = (filename || url || "").toLowerCase();
  return /\.(png|jpe?g|webp|gif|svg)$/.test(str) || str.startsWith("data:image");
}

/** Full-resolution inspection of one uploaded deliverable. */
export function ArtworkPreviewDialog({ media, onClose }: { media: DashboardAttachment | null; onClose: () => void }) {
  return (
    <Dialog open={!!media} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl max-h-[90dvh] overflow-hidden flex flex-col p-4">
        <DialogHeader className="pb-2 border-b border-border/40">
          <DialogTitle className="text-sm font-bold truncate flex items-center justify-between pr-6">
            <span>{media?.filename}</span>
            <a
              href={safeHttpUrl(media?.url) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
            >
              Open Full <ExternalLink className="h-3 w-3" />
            </a>
          </DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-auto flex items-center justify-center p-2 bg-muted/10 rounded-lg">
          {media && isImageFile(media.filename, media.url) ? (
            <img src={media.url ?? undefined} alt={media.filename ?? ""} className="max-h-[75dvh] w-auto max-w-full rounded object-contain shadow-md" />
          ) : (
            <div className="text-center p-8 space-y-3">
              <FileText className="h-12 w-12 text-primary mx-auto" />
              <p className="text-sm font-semibold">{media?.filename}</p>
              <Button onClick={() => window.open(safeHttpUrl(media?.url) ?? "about:blank", "_blank", "noopener,noreferrer")} size="sm" className="gap-1.5">
                <Download className="h-3.5 w-3.5" /> View / Download File
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
