import type { Response } from "express";

/** Escapes every character that is significant in HTML text and attribute values. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/`/g, "&#96;");
}

/**
 * Returns the URL only if it is an absolute http(s) URL, otherwise null.
 * Blocks javascript:, data:, vbscript: and relative values. Use at write time and when rendering.
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Sends a generated HTML document with a locked-down CSP: no script of any kind (inline or
 * remote), no framing, no forms. Inline styles and https images are allowed. Documents must not
 * contain inline scripts or handlers: the client viewer provides Print / Close.
 */
export function sendSandboxedHtml(res: Response, html: string) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "img-src https: data:",
      "font-src https: data:",
      "script-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  return res.send(html);
}

const INTERNAL_UPLOAD_PATH = /^\/api(?:\/v1)?\/uploads\/[A-Za-z0-9._-]{1,200}$/;

/**
 * Accepts an http(s) URL or one of our own upload paths. Returns the normalised value, or null
 * when the value is something else (javascript:, data:, relative paths, ...).
 */
export function safeLinkOrUpload(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (INTERNAL_UPLOAD_PATH.test(trimmed)) return trimmed;
  return safeHttpUrl(trimmed);
}

/**
 * Validates that the given fields of a request body hold only safe links (strings, arrays of
 * strings, or arrays of objects with a `url` property). Empty/null values are allowed.
 * Returns the name of the first offending field, or null when everything is fine.
 */
export function findUnsafeLinkField(body: Record<string, any> | null | undefined, fields: readonly string[]): string | null {
  if (!body) return null;
  const bad = (v: unknown): boolean => {
    if (v === undefined || v === null || v === "") return false;
    if (typeof v === "string") return safeLinkOrUpload(v) === null;
    if (Array.isArray(v)) return v.some(bad);
    if (typeof v === "object") {
      const url = (v as any).url ?? (v as any).href ?? (v as any).link;
      return url === undefined ? false : bad(url);
    }
    return true;
  };
  for (const field of fields) {
    if (bad(body[field])) return field;
  }
  return null;
}
