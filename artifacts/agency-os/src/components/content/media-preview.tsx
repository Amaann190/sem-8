import { useState } from "react";
import { ExternalLink, Layers } from "lucide-react";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { cn } from "@/lib/utils";
import { parseMediaUrl } from "./pc-approval-studio/media";

/** One creative file or link: image, video player, Drive/YouTube/Vimeo embed, or a plain link when none fits. */
export function MediaPreview({ url, alt, className }: { url: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const safe = safeHttpUrl(url);
  if (!safe) return null;
  const media = parseMediaUrl(safe);
  const isImageFile = /\.(jpe?g|png|webp|gif)(\?.*)?$/i.test(safe);

  if (media.type === "iframe" || media.type === "gdrive") {
    return (
      <iframe
        src={media.previewUrl}
        title={alt}
        className={cn("w-full aspect-video border-0 bg-black", className)}
        allow="encrypted-media; fullscreen; picture-in-picture"
        allowFullScreen
      />
    );
  }
  if (media.type === "video" && !isImageFile && !failed) {
    return <video src={media.streamUrl} controls playsInline preload="metadata" className={cn("w-full bg-black", className)} onError={() => setFailed(true)} />;
  }
  if (!failed) {
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer" className="block">
        <img src={media.type === "video" ? media.streamUrl : safe} alt={alt} className={cn("w-full object-contain", className)} onError={() => setFailed(true)} />
      </a>
    );
  }
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className={cn("flex w-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-primary hover:underline", className)}>
      <Layers className="h-6 w-6" />
      <span className="inline-flex items-center gap-1 font-medium">Open file <ExternalLink className="h-3.5 w-3.5" /></span>
      <span className="max-w-full truncate text-muted-foreground">{safe}</span>
    </a>
  );
}

/** The creative to show for a post: the media lists, else the single asset link. */
export function creativeUrlsOf(post: { mediaUrls?: unknown; mediaFiles?: unknown; assetsLink?: string | null }): string[] {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((u): u is string => typeof u === "string" && u.length > 0) : []);
  const fromUrls = strings(post.mediaUrls);
  if (fromUrls.length) return fromUrls;
  const fromFiles = strings(post.mediaFiles);
  if (fromFiles.length) return fromFiles;
  return post.assetsLink ? [post.assetsLink] : [];
}
