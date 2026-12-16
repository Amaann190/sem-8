/**
 * Pure content-calendar helpers (no React, no DOM): date keys, "past date" rules, change-request
 * parsing. `content-constants.ts` re-exports these so existing imports keep working.
 * "Today" is always the IST calendar day (see `@/lib/ist`).
 */
import { format } from "date-fns";
import { toISTDateString, todayIST } from "@/lib/ist";

export interface ContentComment {
  id?: string;
  text?: string;
  comment?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface ClientRevisionInfo {
  subject?: string;
  category?: string;
  priority?: string;
  description?: string;
  attachmentUrl?: string;
  createdAt?: string;
}

const REVISION_MARKER = "[CLIENT REVISION REQUEST";

function commentText(c: unknown): string {
  if (!c || typeof c !== "object") return "";
  const r = c as ContentComment;
  const t = r.text ?? r.comment ?? "";
  return typeof t === "string" ? t : "";
}

/**
 * The server writes a client change request as
 *   [CLIENT REVISION REQUEST - CATEGORY - PRIORITY]
 *   Subject: ...
 *   Description: ...possibly several lines...
 *   Attachment: https://...        (optional, always the last line)
 * The description is everything between `Description:` and the trailing `Attachment:` line, so
 * multi-line descriptions are kept whole and an "Attachment:" line typed in the middle of the
 * description is not mistaken for the real attachment.
 */
export function parseRevisionText(text: string): Omit<ClientRevisionInfo, "createdAt"> | null {
  const start = text.indexOf(REVISION_MARKER);
  if (start < 0) return null;
  const body = text.slice(start).replace(/\r\n/g, "\n");
  const firstNewline = body.indexOf("\n");
  const header = firstNewline < 0 ? body : body.slice(0, firstNewline);
  const rest = firstNewline < 0 ? "" : body.slice(firstNewline + 1);

  const headerMatch = header.match(/^\[CLIENT REVISION REQUEST\s*-\s*(.+?)\s*-\s*([^\]-]+?)\s*\]/);
  const category = headerMatch ? headerMatch[1].trim() : "General";
  const priority = headerMatch ? headerMatch[2].trim() : "NORMAL";

  let attachmentUrl = "";
  let remainder = rest;
  const tail = remainder.match(/\n?Attachment:[ \t]*(\S+)[ \t]*$/);
  if (tail && tail.index !== undefined) {
    attachmentUrl = tail[1];
    remainder = remainder.slice(0, tail.index);
  }

  let subject = "";
  let description = "";
  const descIdx = remainder.search(/(^|\n)Description:/);
  if (descIdx >= 0) {
    const before = remainder.slice(0, descIdx);
    const afterMarker = remainder.slice(descIdx).replace(/^\n?Description:/, "");
    description = afterMarker.replace(/^[ \t]/, "").trim();
    const m = before.match(/(^|\n)Subject:[ \t]*([\s\S]*)$/);
    subject = m ? m[2].trim() : "";
  } else {
    const m = remainder.match(/(^|\n)Subject:[ \t]*([\s\S]*)$/);
    subject = m ? m[2].trim() : "";
  }

  return { category, priority, subject, description, attachmentUrl };
}

export function parseClientRevision(comments: unknown, rejectionNote?: string | null): ClientRevisionInfo | null {
  if (Array.isArray(comments)) {
    for (let i = comments.length - 1; i >= 0; i--) {
      const text = commentText(comments[i]);
      if (!text.includes(REVISION_MARKER)) continue;
      const parsed = parseRevisionText(text);
      if (!parsed) continue;
      const createdAt = (comments[i] as ContentComment)?.createdAt;
      return {
        category: parsed.category,
        priority: parsed.priority,
        subject: parsed.subject || "Revision Requested",
        description: parsed.description || rejectionNote || "",
        attachmentUrl: parsed.attachmentUrl,
        createdAt: typeof createdAt === "string" ? createdAt : undefined,
      };
    }
  }

  if (rejectionNote) {
    return {
      category: "General",
      priority: "HIGH",
      subject: "Client Feedback",
      description: rejectionNote,
    };
  }

  return null;
}

export const isNeedsRevision = (val: unknown): boolean => {
  return val === true || val === "true" || val === 1 || val === "1";
};

/** `YYYY-MM-DD` for a scheduled-at value (string prefix first, otherwise the IST day of the instant). */
export function getPostDateKey(scheduledAt: string | Date | null | undefined): string | null {
  if (!scheduledAt) return null;
  if (typeof scheduledAt === "string") {
    const trimmed = scheduledAt.trim();
    // Fast match for YYYY-MM-DD prefix (e.g. "2026-11-10", "2026-11-10T...", "2026-11-10 ...")
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      return match[1];
    }
  }
  const d = new Date(scheduledAt);
  if (isNaN(d.getTime())) return null;
  return toISTDateString(d);
}

/** Today's date in IST as `YYYY-MM-DD`. */
export function getTodayDateString(): string {
  return todayIST();
}

/** True when the date (a `YYYY-MM-DD[...]` string or a Date) is before today in IST. */
export function isPastDate(val: string | Date | null | undefined): boolean {
  if (!val) return false;
  let key: string | null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return false;
    key = getPostDateKey(trimmed);
  } else {
    key = isNaN(val.getTime()) ? null : toISTDateString(val);
  }
  if (!key) return false;
  return key < todayIST();
}

export function getPostAttachmentUrl(post: {
  assetsLink?: string | null;
  referenceUrl?: string | null;
  mediaUrls?: string[] | null;
} | null | undefined): string | null {
  if (!post) return null;
  if (post.mediaUrls && Array.isArray(post.mediaUrls) && post.mediaUrls.length > 0 && post.mediaUrls[0]) {
    return post.mediaUrls[0];
  }
  if (post.assetsLink && post.assetsLink.trim()) {
    return post.assetsLink.trim();
  }
  if (post.referenceUrl && post.referenceUrl.trim()) {
    return post.referenceUrl.trim();
  }
  return null;
}

/** date-fns `format` that never throws on a missing or invalid value. */
export function formatDateSafe(value: string | Date | null | undefined, pattern: string, fallback = ""): string {
  if (!value) return fallback;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  return format(d, pattern);
}
