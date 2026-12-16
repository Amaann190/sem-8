import type { PostRecord } from "./types";

export type ParsedMedia = {
  type: "video" | "image" | "gdrive" | "iframe" | "unknown";
  streamUrl: string;
  previewUrl: string;
  rawUrl: string;
  /** Real Google Drive thumbnail (only for `gdrive`). */
  thumbnailUrl?: string;
};

export function parseMediaUrl(url?: string | null): ParsedMedia {
  if (!url) return { type: "unknown", streamUrl: "", previewUrl: "", rawUrl: "" };
  const clean = url.trim();

  // Google Drive
  const gdriveMatch = clean.match(/(?:drive\.google\.com\/(?:file\/d\/|open\?id=)|docs\.google\.com\/file\/d\/)([a-zA-Z0-9_-]+)/);
  if (gdriveMatch) {
    const fileId = gdriveMatch[1];
    return {
      type: "gdrive",
      streamUrl: `https://drive.google.com/uc?export=download&id=${fileId}`,
      previewUrl: `https://drive.google.com/file/d/${fileId}/preview`,
      thumbnailUrl: `https://drive.google.com/thumbnail?id=${fileId}&sz=w600`,
      rawUrl: clean,
    };
  }

  // Dropbox direct streaming
  if (clean.includes("dropbox.com")) {
    const directUrl = clean.replace(/(\?|&)dl=[01]/, "$1raw=1").replace(/\?raw=1&/, "?").replace(/\?$/, "");
    const finalStream = directUrl.includes("raw=1") ? directUrl : `${directUrl}${directUrl.includes("?") ? "&" : "?"}raw=1`;
    return {
      type: "video",
      streamUrl: finalStream,
      previewUrl: finalStream,
      rawUrl: clean,
    };
  }

  // YouTube embed
  const ytMatch = clean.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]+)/);
  if (ytMatch) {
    return {
      type: "iframe",
      streamUrl: `https://www.youtube.com/embed/${ytMatch[1]}?autoplay=1`,
      previewUrl: `https://www.youtube.com/embed/${ytMatch[1]}`,
      rawUrl: clean,
    };
  }

  // Vimeo embed
  const vimeoMatch = clean.match(/vimeo\.com\/(?:video\/)?([0-9]+)/);
  if (vimeoMatch) {
    return {
      type: "iframe",
      streamUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
      previewUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
      rawUrl: clean,
    };
  }

  const isVideoExt = /\.(mp4|mov|webm|m4v)(\?.*)?$/i.test(clean);
  const isImageExt = /\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$/i.test(clean);

  if (isVideoExt) {
    return { type: "video", streamUrl: clean, previewUrl: clean, rawUrl: clean };
  }
  if (isImageExt) {
    return { type: "image", streamUrl: clean, previewUrl: clean, rawUrl: clean };
  }

  return { type: "unknown", streamUrl: clean, previewUrl: clean, rawUrl: clean };
}

/** First usable string out of a string-or-array field (the API stores both shapes). */
function firstUrl(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" && first ? first : null;
  }
  return null;
}

/** The URL the post grid shows for a post: cover, then primary asset, then media lists, then latest version. */
export function gridMediaUrl(p: PostRecord): string {
  const versions = Array.isArray(p.assetVersions) ? p.assetVersions : [];
  const lastVersionUrl =
    versions.length > 0 && typeof versions[versions.length - 1]?.url === "string" ? versions[versions.length - 1].url : null;
  return (
    p.coverImageUrl ||
    p.assetsLink ||
    firstUrl(p.mediaUrls) ||
    firstUrl(p.mediaFiles) ||
    lastVersionUrl ||
    p.referenceUrl ||
    ""
  );
}

/** The post's main creative: the asset link, else the first media file. */
export function primaryMediaOf(post: PostRecord | null | undefined): string {
  return post?.assetsLink || (post?.mediaFiles && post.mediaFiles[0]) || "";
}

/** Whether the centre canvas should render a video player (an image never goes in a `<video>`). */
export function isVideoPost(post: PostRecord | null | undefined, parsed: ParsedMedia): boolean {
  if (parsed.type === "image") return false;
  const url = primaryMediaOf(post);
  return (
    parsed.type === "video" ||
    parsed.type === "gdrive" ||
    parsed.type === "iframe" ||
    /\.(mp4|webm|mov)(\?.*)?$/i.test(url) ||
    post?.format === "REEL" ||
    post?.contentType === "REEL" ||
    post?.contentType === "VIDEO"
  );
}

/** Slides shown by the carousel viewer. */
export function carouselSlidesOf(post: PostRecord | null | undefined): string[] {
  if (post?.mediaFiles && post.mediaFiles.length > 0) return post.mediaFiles;
  const primary = primaryMediaOf(post);
  return primary ? [primary] : [];
}
