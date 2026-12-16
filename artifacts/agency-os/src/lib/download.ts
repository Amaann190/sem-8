/**
 * Save a Blob as a file.
 *
 * Two problems the old inline code had: the object URL was revoked right after `click()` (some browsers cancel
 * the download when that happens), and the file name was used as given (path separators and control characters
 * end up in the saved name). Both are handled here.
 */

/** Make a string safe as a file name: no path separators or reserved characters, bounded length. Keeps the extension. */
export function sanitizeFilename(name: string, fallback = "download"): string {
  const cleaned = String(name ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  if (!cleaned) return fallback;
  if (cleaned.length <= 150) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const ext = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : "";
  return cleaned.slice(0, 150 - ext.length) + ext;
}

/** How long an object URL stays alive after the click, so the browser can finish starting the download. */
export const REVOKE_DELAY_MS = 60_000;

/** Download a Blob under a sanitised file name. The object URL is revoked after a delay, not immediately. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = sanitizeFilename(filename);
  a.rel = "noopener noreferrer";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
