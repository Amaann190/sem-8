import { ExternalLink, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { parseMediaUrl } from "./media";
import { useStudio } from "./studio-context";
import { referenceLinksOf, versionsOf } from "./types";

/** An image is shown as an image; only video sources go in a `<video>`. */
function CompareMedia({ url }: { url?: string }) {
  if (!url) return null;
  if (parseMediaUrl(url).type === "image") {
    return <img src={url} alt="Compared version" className="max-h-[380px] w-auto" />;
  }
  return <video src={url} controls className="max-h-[380px] w-auto" />;
}

/** Centre view 4: reference / previous version beside the current edit. */
export function ComparePanel() {
  const { activePost, media } = useStudio();
  if (!activePost) return null;
  const { primaryMediaUrl } = media;
  const versions = versionsOf(activePost);
  const refLink = referenceLinksOf(activePost)[0];

  return (
    <div className="w-full h-full flex flex-col md:flex-row gap-4 items-center justify-center">
      <div className="flex-1 w-full max-w-md h-full flex flex-col border rounded-xl overflow-hidden bg-card/60">
        <div className="p-2 border-b text-xs font-bold bg-muted/40 flex items-center justify-between">
          <span>LEFT: Reference / Previous (v1)</span>
          {refLink?.url && (
            <a href={safeHttpUrl(refLink.url) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-primary flex items-center gap-1 hover:underline">
              Open URL <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
        <div className="flex-1 bg-black/90 flex items-center justify-center min-h-[300px]">
          {versions.length > 1 ? (
            <CompareMedia url={versions[0].url} />
          ) : (
            <div className="text-center text-xs text-muted-foreground p-6">
              <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
              Reference: {refLink?.title || "Reference inspiration video"}
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 w-full max-w-md h-full flex flex-col border rounded-xl overflow-hidden bg-card/60">
        <div className="p-2 border-b text-xs font-bold bg-muted/40 flex items-center justify-between">
          <span>RIGHT: Current Edit ({versions.length ? `v${versions.length}` : "Final"})</span>
          <Badge variant="outline" className="text-xs text-emerald-700 dark:text-emerald-400 border-emerald-300">Active Version</Badge>
        </div>
        <div className="flex-1 bg-black/90 flex items-center justify-center min-h-[300px]">
          {primaryMediaUrl ? (
            <CompareMedia url={primaryMediaUrl} />
          ) : (
            <div className="text-center text-xs text-muted-foreground">No final media file</div>
          )}
        </div>
      </div>
    </div>
  );
}
