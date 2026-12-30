import { downloadBlob } from "@/lib/download";
import { useAuth } from "@/App";
import { can } from "@/lib/finance-access";
import {
  useListInvoices,
  useListQuotations,
  useListPurchaseOrders,
  useListProposals,
  useListLeads,
  useListClients,
  useListProjects,
  useListTasks,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Receipt, FileText, ShoppingCart, ClipboardList,
  TrendingUp, Users, FolderKanban, CheckSquare,
  Download, Sheet, Layers,
} from "lucide-react";
import { format } from "date-fns";
import { ENABLE_PROPOSALS } from "@/lib/constants";
import { LoadErrorState } from "@/components/dashboard/load-error-state";

function fmt(n: number | null | undefined, currency = "₹") {
  if (n == null) return "-";
  return `${currency}${n.toLocaleString("en-IN")}`;
}
function fmtDate(d: string | null | undefined) {
  if (!d) return "-";
  try { return format(new Date(d), "dd MMM yyyy"); } catch { return d; }
}

type SheetDef = {
  name: string;
  /** false = the account may not read this list, so it is neither requested nor shown. */
  allowed?: boolean;
  icon: React.ReactNode;
  color: string;
  badgeClass: string;
  headers: string[];
  rows: (string | number | null)[][];
  loading: boolean;
  /** The list could not be loaded: it is never exported (an empty file would look like "no data"). */
  failed: boolean;
  error?: unknown;
  retry: () => void;
};

async function downloadWorkbook(sheets: SheetDef[], filename: string) {
  // ExcelJS is large: load it only when someone exports (Phase 6, 5.8-1).
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    if (!sheet.rows.length) continue;
    const worksheet = workbook.addWorksheet(sheet.name.slice(0, 31));
    worksheet.addRow(sheet.headers);
    for (const row of sheet.rows) worksheet.addRow(row);
    worksheet.columns = sheet.headers.map((header, index) => ({
      header,
      key: `column_${index}`,
      width: Math.max(header.length, ...sheet.rows.map((row) => String(row[index] ?? "").length)) + 2,
    }));
    worksheet.getRow(1).font = { bold: true };
    worksheet.autoFilter = { from: "A1", to: `${String.fromCharCode(65 + Math.min(sheet.headers.length - 1, 25))}1` };
  }
  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename);
}

function downloadSingle(sheetDef: SheetDef) {
  void downloadWorkbook([sheetDef], `${sheetDef.name.replace(/\s+/g, "_")}.xlsx`);
}

function downloadAll(sheets: SheetDef[]) {
  void downloadWorkbook(sheets, `Agency_OS_Export_${format(new Date(), "yyyy-MM-dd")}.xlsx`);
}

function ExportCard({ sheet }: { sheet: SheetDef }) {
  const preview = sheet.rows.slice(0, 5);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-muted/30">
        <div className="flex items-center gap-3">
          <div className={`flex items-center justify-center h-8 w-8 rounded-lg ${sheet.color}`}>
            {sheet.icon}
          </div>
          <div>
            <p className="font-semibold text-sm text-foreground">{sheet.name}</p>
            {sheet.loading ? (
              <Skeleton className="h-3.5 w-16 mt-1" />
            ) : (
              <p className="text-xs text-muted-foreground">{sheet.rows.length} records</p>
            )}
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 text-xs"
          disabled={sheet.loading || sheet.failed || sheet.rows.length === 0}
          onClick={() => downloadSingle(sheet)}
        >
          <Download className="h-3.5 w-3.5" />
          Export
        </Button>
      </div>

      {sheet.loading ? (
        <div className="p-4 space-y-2">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
        </div>
      ) : sheet.failed ? (
        <LoadErrorState title={`Could not load ${sheet.name.toLowerCase()}`} error={sheet.error} onRetry={sheet.retry} className="m-4 py-8" />
      ) : sheet.rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">No data to export</div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/20">
                {sheet.headers.map((h) => (
                  <TableHead key={h} className="text-xs font-semibold whitespace-nowrap py-2">{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.map((row, ri) => (
                <TableRow key={ri} className="text-xs">
                  {row.map((cell, ci) => (
                    <TableCell key={ci} className="py-2 max-w-[160px] truncate whitespace-nowrap">
                      {cell ?? <span className="text-muted-foreground">—</span>}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {sheet.rows.length > 5 && (
            <p className="text-xs text-muted-foreground text-center py-2 border-t border-border">
              +{sheet.rows.length - 5} more rows in export
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function ExcelReportsPage() {
  const { user } = useAuth();
  // Each list is gated by the permission its endpoint asks for.
  const allowed = {
    invoices: can(user, "invoices.view"),
    quotations: can(user, "quotations.view"),
    purchaseOrders: can(user, "purchase_orders.view"),
    proposals: ENABLE_PROPOSALS && can(user, "proposals.view"),
    leads: can(user, "sales.view"),
    clients: can(user, "clients.view"),
    projects: can(user, "projects.view"),
    tasks: can(user, "tasks.view"),
  };
  const { data: invoices, isLoading: loadInv, isError: errInv, error: eInv, refetch: retryInv } = useListInvoices(undefined, { query: { enabled: allowed.invoices } as any });
  const { data: quotations, isLoading: loadQt, isError: errQt, error: eQt, refetch: retryQt } = useListQuotations({ query: { enabled: allowed.quotations } as any });
  const { data: purchaseOrders, isLoading: loadPO, isError: errPO, error: ePO, refetch: retryPO } = useListPurchaseOrders({ query: { enabled: allowed.purchaseOrders } as any });
  const { data: proposals, isLoading: loadProp, isError: errProp, error: eProp, refetch: retryProp } = useListProposals({ query: { enabled: allowed.proposals } as any });
  const { data: leads, isLoading: loadLeads, isError: errLeads, error: eLeads, refetch: retryLeads } = useListLeads({ query: { enabled: allowed.leads } as any });
  const { data: clients, isLoading: loadClients, isError: errClients, error: eClients, refetch: retryClients } = useListClients(undefined, {
    query: { enabled: allowed.clients } as any,
  });
  const { data: projects, isLoading: loadProj, isError: errProj, error: eProj, refetch: retryProj } = useListProjects({ query: { enabled: allowed.projects } as any });
  const { data: tasks, isLoading: loadTasks, isError: errTasks, error: eTasks, refetch: retryTasks } = useListTasks({ query: { enabled: allowed.tasks } as any });

  const allSheets: SheetDef[] = [
    {
      name: "Invoices",
      allowed: allowed.invoices,
      icon: <Receipt className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
      color: "bg-blue-50 dark:bg-blue-950/40",
      badgeClass: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
      loading: loadInv, failed: errInv, error: eInv, retry: () => void retryInv(),
      headers: ["Invoice #", "Client", "Status", "Issue Date", "Due Date", "Subtotal", "Tax", "Total", "Currency", "Notes"],
      rows: (invoices ?? []).map((inv: any) => [
        inv.number ?? "-",
        inv.clientName ?? inv.client?.companyName ?? "-",
        inv.status ?? "-",
        fmtDate(inv.invoiceDate ?? inv.issueDate ?? inv.createdAt),
        fmtDate(inv.dueDate),
        inv.subtotal ?? 0,
        inv.taxAmount ?? 0,
        inv.total ?? 0,
        inv.currency ?? "INR",
        inv.notes ?? "",
      ]),
    },
    {
      name: "Quotations",
      allowed: allowed.quotations,
      icon: <FileText className="h-4 w-4 text-violet-600 dark:text-violet-400" />,
      color: "bg-violet-50 dark:bg-violet-950/40",
      badgeClass: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
      loading: loadQt, failed: errQt, error: eQt, retry: () => void retryQt(),
      headers: ["Quotation #", "Client", "Status", "Date", "Valid Until", "Subtotal", "Tax", "Total", "Currency"],
      rows: (quotations ?? []).map((q: any) => [
        q.number ?? "-",
        q.clientName ?? q.client?.companyName ?? "-",
        q.status ?? "-",
        fmtDate(q.quotationDate ?? q.date ?? q.issueDate ?? q.createdAt),
        fmtDate(q.validUntil),
        q.subtotal ?? 0,
        q.taxAmount ?? 0,
        q.total ?? 0,
        q.currency ?? "INR",
      ]),
    },
    {
      name: "Purchase Orders",
      allowed: allowed.purchaseOrders,
      icon: <ShoppingCart className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />,
      color: "bg-emerald-50 dark:bg-emerald-950/40",
      badgeClass: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
      loading: loadPO, failed: errPO, error: ePO, retry: () => void retryPO(),
      headers: ["PO #", "Vendor / Client", "Status", "Date", "Subtotal", "Tax", "Total", "Notes"],
      rows: (purchaseOrders ?? []).map((po: any) => [
        po.number ?? "-",
        po.clientName ?? po.vendorNameSnapshot ?? "-",
        po.status ?? "-",
        fmtDate(po.orderDate ?? po.date ?? po.createdAt),
        po.subtotal ?? 0,
        po.taxAmount ?? 0,
        po.total ?? 0,
        po.notes ?? "",
      ]),
    },
    ...(ENABLE_PROPOSALS ? [{
      name: "Proposals",
      allowed: allowed.proposals,
      icon: <ClipboardList className="h-4 w-4 text-amber-700 dark:text-amber-400" />,
      color: "bg-amber-50 dark:bg-amber-950/40",
      badgeClass: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
      loading: loadProp, failed: errProp, error: eProp, retry: () => void retryProp(),
      headers: ["Title", "Client", "Status", "Template", "Created"],
      rows: (proposals ?? []).map((p: any) => [
        p.title ?? "-",
        p.client?.companyName ?? p.clientName ?? "-",
        p.status ?? "-",
        p.template ?? "-",
        fmtDate(p.createdAt),
      ]),
    }] : []),
    {
      name: "Leads & Sales",
      allowed: allowed.leads,
      icon: <TrendingUp className="h-4 w-4 text-pink-600 dark:text-pink-400" />,
      color: "bg-pink-50 dark:bg-pink-950/40",
      badgeClass: "bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300",
      loading: loadLeads, failed: errLeads, error: eLeads, retry: () => void retryLeads(),
      headers: ["Title", "Company", "Contact", "Email", "Stage", "Value", "Created"],
      rows: (leads ?? []).map((l: any) => [
        l.title ?? "-",
        l.companyName ?? "-",
        l.contactName ?? "-",
        l.email ?? "-",
        l.stage ?? "-",
        l.value ?? 0,
        fmtDate(l.createdAt),
      ]),
    },
    {
      name: "Clients",
      allowed: allowed.clients,
      icon: <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />,
      color: "bg-indigo-50 dark:bg-indigo-950/40",
      badgeClass: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
      loading: loadClients, failed: errClients, error: eClients, retry: () => void retryClients(),
      headers: ["Company", "Contact Person", "Email", "Phone", "Category", "Health", "Notes"],
      rows: (clients ?? []).map((c: any) => [
        c.companyName ?? "-",
        c.contactPerson ?? "-",
        c.email ?? "-",
        c.phone ?? "-",
        c.category ?? "-",
        c.health ?? "-",
        c.notes ?? "",
      ]),
    },
    {
      name: "Projects",
      allowed: allowed.projects,
      icon: <FolderKanban className="h-4 w-4 text-cyan-700 dark:text-cyan-400" />,
      color: "bg-cyan-50 dark:bg-cyan-950/40",
      badgeClass: "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300",
      loading: loadProj, failed: errProj, error: eProj, retry: () => void retryProj(),
      headers: ["Title", "Client", "Status", "Budget", "Start Date", "Due Date", "Description"],
      rows: (projects ?? []).map((p: any) => [
        p.name ?? p.title ?? "-",
        p.client?.companyName ?? p.clientName ?? "-",
        p.status ?? "-",
        p.budget ?? 0,
        fmtDate(p.startDate),
        fmtDate(p.dueDate ?? p.endDate),
        p.description ?? "",
      ]),
    },
    {
      name: "Tasks",
      allowed: allowed.tasks,
      icon: <CheckSquare className="h-4 w-4 text-rose-700 dark:text-rose-400" />,
      color: "bg-rose-50 dark:bg-rose-950/40",
      badgeClass: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
      loading: loadTasks, failed: errTasks, error: eTasks, retry: () => void retryTasks(),
      headers: ["Title", "Status", "Priority", "Project", "Assignee", "Due Date", "Description"],
      rows: (tasks ?? []).map((t: any) => [
        t.title ?? "-",
        t.status ?? "-",
        t.priority ?? "-",
        t.projectName ?? t.project?.name ?? t.projectTitle ?? "-",
        t.assigneeName ?? t.assignee?.name ?? "-",
        fmtDate(t.dueDate),
        t.description ?? "",
      ]),
    },
  ];

  const sheets = allSheets.filter((s) => s.allowed);
  const allLoading = sheets.some((s) => s.loading);
  const totalRecords = sheets.reduce((sum, s) => sum + s.rows.length, 0);
  const nonEmptySheets = sheets.filter((s) => s.rows.length > 0 && !s.failed);
  const failedSheets = sheets.filter((s) => s.failed);

  return (
    <div className="flex flex-col h-full overflow-auto">
      {/* Header */}
      <div className="sticky top-0 z-20 bg-background border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center h-9 w-9 rounded-xl bg-green-100 dark:bg-green-950/40">
              <Sheet className="h-5 w-5 text-green-700 dark:text-green-400" />
            </div>
            <div>
              <h1 className="text-xl font-bold font-heading text-foreground">Excel Reports</h1>
              <p className="text-xs text-muted-foreground mt-0.5">
                Export your agency data to .xlsx — ready for analysis in Excel or Google Sheets
              </p>
            </div>
          </div>

          <Button
            className="gap-2 bg-green-700 hover:bg-green-800 text-white"
            disabled={allLoading || failedSheets.length > 0 || nonEmptySheets.length === 0}
            onClick={() => downloadAll(sheets)}
          >
            <Layers className="h-4 w-4" />
            Export All ({nonEmptySheets.length} sheets)
          </Button>
        </div>

        {/* Stats strip */}
        <div className="flex gap-4 mt-3 flex-wrap">
          {sheets.map((s) => (
            <div key={s.name} className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">{s.name}:</span>
              {s.loading ? (
                <Skeleton className="h-4 w-8" />
              ) : s.failed ? (
                <span className="text-xs font-semibold text-destructive">failed</span>
              ) : (
                <Badge variant="secondary" className={`text-xs px-1.5 py-0 ${s.badgeClass}`}>
                  {s.rows.length}
                </Badge>
              )}
            </div>
          ))}
        </div>
      </div>

      {failedSheets.length > 0 && (
        <div role="alert" className="mx-6 mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
          <p className="text-foreground">
            Could not load {failedSheets.map((s) => s.name).join(", ")}. "Export All" is turned off until every list loads, so a file is never missing data without you knowing.
          </p>
          <Button variant="outline" size="sm" className="text-xs" onClick={() => failedSheets.forEach((s) => s.retry())}>
            Retry
          </Button>
        </div>
      )}

      {/* Grid of export cards */}
      <div className="p-6 grid grid-cols-1 xl:grid-cols-2 gap-5">
        {sheets.map((sheet) => (
          <ExportCard key={sheet.name} sheet={sheet} />
        ))}
      </div>
    </div>
  );
}
