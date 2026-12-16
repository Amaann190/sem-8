import React from "react";
import { Instagram, Youtube, Facebook, Linkedin } from "lucide-react";

export {
  parseClientRevision,
  parseRevisionText,
  isNeedsRevision,
  getPostDateKey,
  getTodayDateString,
  isPastDate,
  getPostAttachmentUrl,
  formatDateSafe,
} from "./content-logic";
export type { ClientRevisionInfo, ContentComment } from "./content-logic";
import type { ContentComment } from "./content-logic";
import { safeHttpUrl } from "@/lib/pdf-utils";

export const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  IDEA: { label: "Idea", className: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  SCRIPTING: { label: "Scripting", className: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300" },
  SHOOTING: { label: "Shooting", className: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300" },
  DESIGNING: { label: "Designing", className: "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300" },
  PRODUCTION: { label: "Production", className: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300" },
  IN_REVIEW: { label: "In Review", className: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300" },
  ADMIN_APPROVED: { label: "Approved", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" },
  SCHEDULED: { label: "Scheduled", className: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300" },
  PUBLISHED: { label: "Published", className: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300" },
  // Statuses the server also writes (content.ts status enum, publish/verify routes). They must exist here so a
  // post in one of them never renders without a label/colour (the day dialog used to crash on them).
  SCHEDULING: { label: "Scheduling", className: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" },
  POSTED: { label: "Posted", className: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300" },
  COMPLETED: { label: "Completed", className: "bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300" },
  CANCELLED: { label: "Cancelled", className: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
};

/** Statuses the post form may set (the server's PATCH enum; COMPLETED and CANCELLED are written by the server only). */
export const STATUS_OPTIONS = [
  "IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW",
  "ADMIN_APPROVED", "SCHEDULING", "SCHEDULED", "POSTED", "PUBLISHED",
] as const;

/** Never undefined: unknown or missing statuses fall back to IDEA, then to a raw-text label. */
export function getStatusConfig(status: string | null | undefined): { label: string; className: string } {
  const key = String(status ?? "IDEA").toUpperCase();
  const known = STATUS_CONFIG[key];
  if (known) return known;
  const label = key.charAt(0) + key.slice(1).toLowerCase().replace(/_/g, " ");
  return { label, className: STATUS_CONFIG.IDEA.className };
}

export const FORMAT_OPTIONS = ["VIDEO", "PHOTO", "GRAPHIC", "CAROUSEL", "REEL", "STORY", "ANIMATION", "INFOGRAPHIC"];
export const PLATFORM_OPTIONS = ["INSTAGRAM", "FACEBOOK", "YOUTUBE", "LINKEDIN", "TIKTOK", "TWITTER", "PINTEREST"];

export const PLATFORM_ICON: Record<string, React.ReactNode> = {
  INSTAGRAM: React.createElement(Instagram, { className: "h-3.5 w-3.5 text-pink-600 dark:text-pink-400" }),
  YOUTUBE: React.createElement(Youtube, { className: "h-3.5 w-3.5 text-red-600 dark:text-red-400" }),
  FACEBOOK: React.createElement(Facebook, { className: "h-3.5 w-3.5 text-blue-600 dark:text-blue-400" }),
  LINKEDIN: React.createElement(Linkedin, { className: "h-3.5 w-3.5 text-blue-600" }),
  TIKTOK: React.createElement("span", { className: "h-3.5 w-3.5 text-xs font-bold leading-none" }, "TK"),
  TWITTER: React.createElement("span", { className: "h-3.5 w-3.5 text-xs font-bold leading-none" }, "𝕏"),
  PINTEREST: React.createElement("span", { className: "h-3.5 w-3.5 text-xs font-bold leading-none" }, "P"),
};

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export type PostRecord = {
  id: string;
  platform?: string | null;
  contentType?: string | null;
  status?: string | null;
  caption?: string | null;
  scheduledAt?: string | null;
  shootDate?: string | null;
  clientId?: string | null;
  clientName?: string | null;
  referenceUrl?: string | null;
  assetsLink?: string | null;
  mediaUrls?: string[] | null;
  format?: string | null;
  needsRevision?: string | null;
  approvalStatus?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  title?: string | null;
  rejectionNote?: string | null;
  customProperties?: { key: string; value: string }[] | null;
  comments?: ContentComment[] | null;
  ideationAssignedTo?: string | null;
  videographerId?: string | null;
  editorId?: string | null;
  approverId?: string | null;
  currentOwnerId?: string | null;
  conceptHook?: string | null;
  scriptBody?: string | null;
  scriptScenes?: any[] | null;
  referenceLinks?: any[] | null;
  trendingAudioUrl?: string | null;
  shotList?: any[] | null;
  shootLocation?: string | null;
  shootTimeSlot?: string | null;
  shootEquipmentProps?: any[] | null;
  rawFootageUrl?: string | null;
  shootCompletedAt?: string | null;
  videographerNotes?: string | null;
  mediaFiles?: string[] | null;
  coverImageUrl?: string | null;
  assetVersions?: any[] | null;
  qcChecklist?: Record<string, boolean> | null;
  internalApprovalStatus?: string | null;
  internalApprovedBy?: string | null;
  internalApprovedAt?: string | null;
  isFastTrack?: string | boolean | null;
  createdAt?: string | null;
  // Fields the list endpoint returns that the calendar/drawer read.
  assigneeId?: string | null;
  publisherId?: string | null;
  taskDueDate?: string | null;
  clientStatus?: string | null;
  clientCategory?: string | null;
};

export function triggerFileDownload(url: string, filename?: string) {
  const safe = safeHttpUrl(url);
  if (!safe) return;
  const a = document.createElement("a");
  a.href = safe;
  if (filename) {
    a.download = filename;
  } else {
    const parts = safe.split("/");
    const last = parts[parts.length - 1];
    a.download = last && last.length > 0 ? last : "media-file";
  }
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export type PanelState =
  | { mode: "closed" }
  | { mode: "create"; defaultDate?: string }
  | { mode: "edit"; post: PostRecord };

export function emptyDraft(defaultDate?: string, clientId = "") {
  return {
    title: "",
    platform: "INSTAGRAM",
    contentType: "POST",
    status: "IDEA",
    caption: "",
    scheduledAt: defaultDate ?? "",
    shootDate: "",
    taskDueDate: "",
    clientId,
    assigneeId: "",
    publisherId: "",
    assetsLink: "",
    format: "",
    needsRevision: false as boolean | string,
    approvalStatus: "PENDING" as string,
    rejectionNote: "",
    customProperties: [] as { key: string; value: string }[],
    comments: [] as ContentComment[],
  };
}

export type PostDraft = ReturnType<typeof emptyDraft>;

export { buildShareUrl } from "@/lib/share-url";
