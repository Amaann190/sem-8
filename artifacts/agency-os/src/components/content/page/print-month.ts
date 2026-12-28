import { toast } from "sonner";
import { format } from "date-fns";
import { esc, openPrintWindow } from "@/lib/pdf-print";
import { getStatusConfig, getPostDateKey, type PostRecord } from "../content-constants";

export function printContentMonth(opts: {
  posts: PostRecord[];
  /** Omitted when the list or grid (all months) is printed. */
  month?: Date;
  activeClientId: string;
  activeClientName?: string;
}) {
  const { posts, month, activeClientId, activeClientName } = opts;
  const showClientColumn = !activeClientId;
  const rows = posts
    .slice()
    .sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""))
    .map((post) => {
      const dateKey = post.scheduledAt ? getPostDateKey(post.scheduledAt) : null;
      const dateLabel = dateKey
        ? format(new Date(`${dateKey}T12:00:00`), "EEE, MMM d")
        : "Unscheduled";
      const statusLabel = getStatusConfig(post.status).label;
      const content = [
        post.title ? `<strong>${esc(post.title)}</strong>` : "",
        post.caption ? `<div style="margin-top:4px;color:#475569">${esc(post.caption)}</div>` : "",
      ].filter(Boolean).join("");
      return `<tr>
        <td>${esc(dateLabel)}</td>
        ${showClientColumn ? `<td>${esc(post.clientName || "—")}</td>` : ""}
        <td>${esc(post.platform || "—")}</td>
        <td>${esc(post.format || post.contentType || "—")}</td>
        <td>${esc(statusLabel)}</td>
        <td>${content || "—"}</td>
      </tr>`;
    })
    .join("");
  const monthLabel = month ? format(month, "MMMM yyyy") : "All months";
  const columnCount = showClientColumn ? 6 : 5;
  const clientLabel = showClientColumn ? "All clients" : activeClientName || "Selected client";
  const html = `<div class="page-container" style="padding:32px">
    <h1 style="font-size:24px;color:#1e1b4b">Content Calendar</h1>
    <p style="margin:8px 0 22px;color:#64748b">${esc(monthLabel)} · ${esc(clientLabel)} · ${posts.length} post${posts.length === 1 ? "" : "s"}</p>
    <table style="width:100%;border-collapse:collapse;font-size:11px">
      <thead><tr style="background:#f1f5f9;text-align:left">
        <th style="padding:9px;border:1px solid #cbd5e1">Date</th>
        ${showClientColumn ? '<th style="padding:9px;border:1px solid #cbd5e1">Client</th>' : ""}
        <th style="padding:9px;border:1px solid #cbd5e1">Platform</th>
        <th style="padding:9px;border:1px solid #cbd5e1">Format</th>
        <th style="padding:9px;border:1px solid #cbd5e1">Status</th>
        <th style="padding:9px;border:1px solid #cbd5e1">Content</th>
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="${columnCount}" style="padding:18px;border:1px solid #cbd5e1;text-align:center;color:#64748b">No posts match this month and filter.</td></tr>`}</tbody>
    </table>
  </div>`;
  const opened = openPrintWindow(html, `Content Calendar - ${monthLabel}`);
  if (!opened) toast.error("Popup blocked. Please allow popups for this site.");
}
