import path from "path";

/**
 * Server-side upload policy. The client-supplied MIME type and file name are never trusted:
 * only these extensions are stored, and the stored name is random + the allow-listed extension.
 * SVG, HTML, XML and JS are blocked because they can carry script.
 */
const IMAGE_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const DOC_EXT: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  csv: "text/csv",
  txt: "text/plain",
};

const MEDIA_EXT: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
};

const OTHER_EXT: Record<string, string> = {
  zip: "application/zip",
};

export const ALLOWED_UPLOAD_EXTENSIONS: Record<string, string> = {
  ...IMAGE_EXT,
  ...DOC_EXT,
  ...MEDIA_EXT,
  ...OTHER_EXT,
};

/** Extensions that may be shown inline by the browser: raster images, pdf, audio and video. */
const INLINE_EXTENSIONS = new Set<string>([
  ...Object.keys(IMAGE_EXT),
  "pdf",
  ...Object.keys(MEDIA_EXT),
]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "application/zip": "zip",
};

const DANGEROUS_MIME = /(svg|html|xml|javascript|ecmascript|x-sh|x-httpd)/i;

/**
 * Returns the lowercase allow-listed extension for an upload, or null when it must be rejected.
 * A name without an extension falls back to the (safe) MIME type.
 */
export function resolveUploadExtension(originalName: string, mimeType: string): string | null {
  const mime = String(mimeType || "").toLowerCase();
  if (DANGEROUS_MIME.test(mime)) return null;

  const raw = path.extname(String(originalName || "")).replace(/^\./, "").toLowerCase();
  if (raw) {
    return Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_EXTENSIONS, raw) ? raw : null;
  }
  return MIME_TO_EXT[mime] ?? null;
}

export function mimeForExtension(ext: string): string {
  return ALLOWED_UPLOAD_EXTENSIONS[ext.toLowerCase()] ?? "application/octet-stream";
}

/**
 * The allow-listed extension for a MIME type (used when a file arrives as a data URL, which has a type but no name),
 * or null when the type is not allowed (SVG, HTML, XML, JS and anything unknown).
 */
export function extensionForMime(mimeType: string): string | null {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (!mime || DANGEROUS_MIME.test(mime)) return null;
  if (Object.prototype.hasOwnProperty.call(MIME_TO_EXT, mime)) return MIME_TO_EXT[mime];
  for (const [ext, known] of Object.entries(ALLOWED_UPLOAD_EXTENSIONS)) {
    if (known === mime) return ext;
  }
  return null;
}

export function isInlineExtension(ext: string): boolean {
  return INLINE_EXTENSIONS.has(ext.toLowerCase());
}

/**
 * Headers for serving anything from /uploads. Applied to every response, including legacy
 * files with extensions that are no longer accepted (those are forced to download).
 */
export function uploadResponseHeaders(filename: string): Record<string, string> {
  const ext = path.extname(filename).replace(/^\./, "").toLowerCase();
  const inline = isInlineExtension(ext);
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    // The sandbox token stops any document that does get rendered from running script or
    // reaching same-origin storage. PDFs are exempt from `sandbox` only because Chrome's
    // built-in PDF viewer refuses to render under it; a PDF cannot run script in the page origin.
    "Content-Security-Policy": ext === "pdf" ? "default-src 'none'" : "sandbox; default-src 'none'",
  };
  if (!inline) {
    headers["Content-Disposition"] = `attachment; filename="${filename.replace(/[^\w.\-]/g, "_")}"`;
  }
  return headers;
}
