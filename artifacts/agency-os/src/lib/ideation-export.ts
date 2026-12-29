import { openPrintWindow, esc } from "./pdf-print";
import { safeHttpUrl } from "./pdf-utils";
import { downloadBlob } from "./download";

export interface IdeationExportOverview {
  totalPlanned: number;
  totalCreated: number;
  ideasCompleted: number;
  awaitingSubmission: number;
  awaitingApproval: number;
  approved: number;
  rejected: number;
  changesRequested: number;
  notStarted: number;
  productionReady: number;
  withoutReferences: number;
  overdueIdeation: number;
}

export interface IdeationExportItem {
  id: string;
  clientName: string;
  campaignName?: string | null;
  month: string;
  proposedDate?: string | null;
  contentType: string;
  contentPillar?: string | null;
  title: string;
  mainConcept?: string | null;
  creativeDirection?: string | null;
  objective?: string | null;
  targetAudience?: string | null;
  hook?: string | null;
  outline?: string | null;
  captionDirection?: string | null;
  cta?: string | null;
  ideatorName: string;
  reviewerName: string;
  status: string;
  approvedAt?: string | null;
  reviewerComments?: string | null;
  revisionCount: number;
  references: Array<{ id: string; type: string; title?: string | null; url?: string | null; fileUrl?: string | null; notes?: string | null }>;
  linkedPost?: {
    status?: string | null;
    assetsLink?: string | null;
    publishedUrl?: string | null;
    publishingStatus?: string | null;
  } | null;
}

export async function exportMonthlyIdeationExcel(params: {
  clientLabel: string;
  month: string;
  targets: Record<string, number>;
  overview: IdeationExportOverview;
  ideas: IdeationExportItem[];
}) {
  // ExcelJS is large: load it only when someone exports (Phase 6, 5.8-1).
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "AGENCY OS AgencyOS";
  wb.created = new Date();

  // Sheet 1: Summary
  const summary = wb.addWorksheet("Summary");
  summary.columns = [
    { header: "Metric / Target", key: "label", width: 34 },
    { header: "Value", key: "value", width: 28 },
  ];
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A1A54" } };

  const rows: Array<[string, string | number]> = [
    ["Client", params.clientLabel],
    ["Month & Year", params.month || "All Months"],
    ["Generated At", new Date().toLocaleString("en-IN")],
    ["", ""],
    ["Total Planned Content", params.overview.totalPlanned],
    ["Total Ideas Created", params.overview.totalCreated],
    ["Ideas Completed / Approved", params.overview.ideasCompleted],
    ["Production-Ready Ideas", params.overview.productionReady],
    ["Awaiting Submission (Draft)", params.overview.awaitingSubmission],
    ["Awaiting Approval", params.overview.awaitingApproval],
    ["Changes Requested", params.overview.changesRequested],
    ["Rejected", params.overview.rejected],
    ["Not Started", params.overview.notStarted],
    ["Content Without References", params.overview.withoutReferences],
    ["Overdue Ideation", params.overview.overdueIdeation],
    ["", ""],
    ["Deliverable Targets (Monthly Plan)", ""],
    ...Object.entries(params.targets || {}).map(([k, v]) => [`  Target: ${k}`, Number(v) || 0] as [string, number]),
  ];
  for (const [label, value] of rows) {
    summary.addRow({ label, value });
  }

  // Sheet 2: Detailed Content Ideas
  const detail = wb.addWorksheet("Ideation Details");
  detail.columns = [
    { header: "Client", key: "clientName", width: 20 },
    { header: "Month", key: "month", width: 12 },
    { header: "Campaign", key: "campaignName", width: 20 },
    { header: "Content Type", key: "contentType", width: 15 },
    { header: "Proposed Date", key: "proposedDate", width: 14 },
    { header: "Idea Title", key: "title", width: 28 },
    { header: "Complete Concept", key: "concept", width: 42 },
    { header: "References & Links", key: "references", width: 42 },
    { header: "Assigned Ideator", key: "ideatorName", width: 18 },
    { header: "Reviewer", key: "reviewerName", width: 18 },
    { header: "Approval Status", key: "status", width: 22 },
    { header: "Approval Date", key: "approvedAt", width: 16 },
    { header: "Reviewer Comments", key: "reviewerComments", width: 30 },
    { header: "Revisions", key: "revisionCount", width: 10 },
    { header: "Final Approved Idea", key: "finalApproved", width: 28 },
    { header: "Production Status", key: "productionStatus", width: 18 },
    { header: "Final Asset Link", key: "assetLink", width: 30 },
    { header: "Publication Status", key: "pubStatus", width: 18 },
    { header: "Actual Published Link", key: "pubUrl", width: 30 },
  ];
  detail.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  detail.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A1A54" } };

  for (const idea of params.ideas) {
    const refText = idea.references
      .map((r) => `${r.type}: ${r.url || r.fileUrl || r.notes || r.title || ""}`.trim())
      .join("\n");
    // The first safe web address; a path such as /api/uploads/... does not open from a workbook.
    const firstUrl = idea.references.map((r) => safeHttpUrl(r.url)).find((u) => u && !u.startsWith("/"));
    const isApproved = ["APPROVED", "READY_FOR_PRODUCTION"].includes(idea.status);

    const added = detail.addRow({
      clientName: idea.clientName,
      month: idea.month,
      campaignName: idea.campaignName || "—",
      contentType: idea.contentType,
      proposedDate: idea.proposedDate || "—",
      title: idea.title,
      concept: [
        idea.mainConcept,
        idea.hook ? `Hook: ${idea.hook}` : "",
        idea.creativeDirection ? `Direction: ${idea.creativeDirection}` : "",
        idea.cta ? `CTA: ${idea.cta}` : "",
      ].filter(Boolean).join("\n"),
      references: refText || "No references attached",
      ideatorName: idea.ideatorName,
      reviewerName: idea.reviewerName,
      status: idea.status,
      approvedAt: idea.approvedAt ? String(idea.approvedAt).split("T")[0] : "—",
      reviewerComments: idea.reviewerComments || "—",
      revisionCount: idea.revisionCount,
      finalApproved: isApproved ? idea.title : "Pending",
      productionStatus: idea.linkedPost?.status || (isApproved ? "Not Started" : "Awaiting Idea Approval"),
      assetLink: idea.linkedPost?.assetsLink || "—",
      pubStatus: idea.linkedPost?.publishingStatus || "NOT_PUBLISHED",
      pubUrl: idea.linkedPost?.publishedUrl || "—",
    });

    if (firstUrl) {
      added.getCell("references").value = { text: refText, hyperlink: firstUrl };
      added.getCell("references").font = { color: { argb: "FF2563EB" }, underline: true };
    }
    added.alignment = { wrapText: true, vertical: "top" };
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  downloadBlob(blob, `Ideation_Report_${params.clientLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}_${params.month || "All"}.xlsx`);
}

export function exportMonthlyIdeationPdf(params: {
  clientLabel: string;
  month: string;
  targets: Record<string, number>;
  overview: IdeationExportOverview;
  ideas: IdeationExportItem[];
}) {
  const targetBadges = Object.entries(params.targets || {})
    .filter(([, v]) => Number(v) > 0)
    .map(([k, v]) => `<span class="pill">${esc(k)}: <strong>${Number(v)}</strong></span>`)
    .join(" ");

  const rowsHtml = params.ideas.map((idea, idx) => {
    const refsHtml = idea.references.length > 0
      ? idea.references.map((r) => {
          const link = r.url || r.fileUrl;
          if (!link) return `<div>${esc(r.type)}: ${esc(r.notes || "")}</div>`;
          const label = `${esc(r.type)}: ${esc(r.title || link)}`;
          const safeLink = safeHttpUrl(link);
          return safeLink ? `<div><a href="${esc(safeLink)}" target="_blank">${label}</a></div>` : `<div>${label}</div>`;
        }).join("")
      : `<span style="color:#dc2626">Missing references</span>`;

    const publishedUrl = idea.linkedPost?.publishedUrl;
    const liveLink = safeHttpUrl(publishedUrl);
    const published = liveLink ? `<a href="${esc(liveLink)}">Live Link</a>` : publishedUrl ? "Published" : "Not published";

    return `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(idea.title)}</strong><div class="sub">${esc(idea.clientName)} • ${esc(idea.contentType)}</div></td>
        <td>${esc(idea.proposedDate || "—")}</td>
        <td><div>${esc(idea.mainConcept || "—")}</div>${idea.hook ? `<div class="sub">Hook: ${esc(idea.hook)}</div>` : ""}</td>
        <td>${refsHtml}</td>
        <td>${esc(idea.ideatorName)}<div class="sub">Rev: ${esc(idea.reviewerName)}</div></td>
        <td><strong>${esc(idea.status)}</strong><div class="sub">Revisions: ${idea.revisionCount}</div></td>
        <td>${esc(idea.linkedPost?.status || "—")}<div class="sub">${published}</div></td>
      </tr>
    `;
  }).join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Monthly Ideation Report — ${esc(params.clientLabel)} (${esc(params.month)})</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9px; color: #64748b; } }
    * { box-sizing: border-box; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; padding: 18px; color: #0f172a; font-size: 11px; }
    .header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #4C1D95; padding-bottom: 10px; margin-bottom: 14px; }
    .brand { font-size: 18px; font-weight: 800; color: #4C1D95; }
    .meta { text-align: right; font-size: 11px; color: #475569; }
    .summary-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; background: #f8fafc; }
    .kpi-val { font-size: 16px; font-weight: 700; color: #4C1D95; }
    .kpi-lbl { font-size: 9px; color: #64748b; text-transform: uppercase; }
    .pill { display: inline-block; padding: 3px 8px; border: 1px solid #cbd5e1; border-radius: 99px; font-size: 10px; margin-right: 6px; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px; text-align: left; vertical-align: top; }
    th { background: #4C1D95; color: #fff; font-size: 10px; text-transform: uppercase; }
    .sub { font-size: 9.5px; color: #475569; margin-top: 2px; }
    a { color: #2563eb; text-decoration: underline; word-break: break-all; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">AGENCY OS — Monthly Content Ideation Report</div>
      <div style="margin-top:4px;">Client: <strong>${esc(params.clientLabel)}</strong> &nbsp;|&nbsp; Period: <strong>${esc(params.month || "All Months")}</strong></div>
    </div>
    <div class="meta">Generated ${new Date().toLocaleDateString("en-IN")}</div>
  </div>
  <div class="summary-grid">
    <div class="kpi"><div class="kpi-val">${params.overview.totalPlanned}</div><div class="kpi-lbl">Planned</div></div>
    <div class="kpi"><div class="kpi-val">${params.overview.ideasCompleted}</div><div class="kpi-lbl">Approved</div></div>
    <div class="kpi"><div class="kpi-val">${params.overview.awaitingApproval}</div><div class="kpi-lbl">Awaiting Approval</div></div>
    <div class="kpi"><div class="kpi-val">${params.overview.changesRequested}</div><div class="kpi-lbl">Changes Req.</div></div>
    <div class="kpi"><div class="kpi-val">${params.overview.withoutReferences}</div><div class="kpi-lbl">No References</div></div>
    <div class="kpi"><div class="kpi-val">${params.overview.overdueIdeation}</div><div class="kpi-lbl">Overdue</div></div>
  </div>
  ${targetBadges ? `<div style="margin-bottom:8px;"><strong>Targets:</strong> ${targetBadges}</div>` : ""}
  <table>
    <thead>
      <tr>
        <th style="width:28px">#</th>
        <th style="width:16%">Idea & Format</th>
        <th style="width:9%">Date</th>
        <th style="width:22%">Concept & Hook</th>
        <th style="width:18%">References</th>
        <th style="width:12%">Owner / Rev</th>
        <th style="width:11%">Status</th>
        <th style="width:12%">Production / Live</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || `<tr><td colspan="8" style="text-align:center;">No ideas found for the selected filters.</td></tr>`}</tbody>
  </table>
</body>
</html>`;

  openPrintWindow(html, `Ideation_Report_${params.clientLabel}_${params.month}`);
}
