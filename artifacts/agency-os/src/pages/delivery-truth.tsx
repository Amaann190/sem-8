import { downloadBlob } from "@/lib/download";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useListClientOptions } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  ShieldCheck, AlertTriangle, CheckCircle2, Clock, Camera, FileSpreadsheet, ArrowUpRight, Lock,
} from "lucide-react";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";

interface AlertRow {
  id: string;
  category: string;
  severity: string;
  title: string;
  subtitle: string;
  responsibleName: string;
  actionUrl: string;
  dueDate?: string | null;
}

interface ClientDeliveryRow {
  clientId: string;
  clientName: string;
  planned: number;
  ideated: number;
  approved: number;
  uploaded: number;
  scheduled?: number;
  published: number;
  verified: number;
  cancelled?: number;
  remaining: number;
  deliveryPct: number;
  atRisk?: boolean;
}

interface DeliverableRow {
  id: string;
  clientName: string;
  title: string;
  contentType: string;
  ideationStatus: string;
  creativeStatus: string;
  finalFileStatus: string;
  publishingStatus: string;
  liveUrlStatus: string;
  liveUrl?: string | null;
  nextAction: string;
  responsibleName: string;
  dueDate?: string | null;
}

interface DashboardData {
  kpis?: Record<string, number>;
  alerts?: AlertRow[];
  clientDeliveries?: ClientDeliveryRow[];
  deliverables?: DeliverableRow[];
}

interface SnapshotRow {
  id: string;
  month: string;
  createdAt: string;
  snapshotJson?: { kpis?: Record<string, number> } | null;
}

/** How many deliverable cards the page draws; the header always shows the full count. */
const DELIVERABLE_CARD_LIMIT = 12;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;

export default function DeliveryTruthPage() {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const [month, setMonth] = useState(currentMonthIST());
  const [clientId, setClientId] = useState("ALL");
  const [freezing, setFreezing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const { data: clients = [] } = useListClientOptions();

  const validMonth = MONTH_PATTERN.test(month);

  const { data, isLoading, isError, error, refetch } = useQuery<DashboardData>({
    queryKey: ["/api/delivery-truth/dashboard", month, clientId],
    enabled: validMonth,
    queryFn: ({ signal }) => {
      const p = new URLSearchParams({ month });
      if (clientId !== "ALL") p.set("clientId", clientId);
      return apiJson<DashboardData>(`/api/delivery-truth/dashboard?${p.toString()}`, { signal });
    },
  });

  const { data: snapshots = [], isError: snapshotsFailed, error: snapshotsError } = useQuery<SnapshotRow[]>({
    queryKey: ["/api/delivery-truth/snapshots", month],
    enabled: validMonth,
    queryFn: ({ signal }) => apiJson<SnapshotRow[]>(`/api/delivery-truth/snapshots?month=${encodeURIComponent(month)}`, { signal }),
  });

  async function freezeSnapshot() {
    if (freezing || !validMonth) return;
    if (!(await confirmAction({
      title: `Freeze the ${month} snapshot?`,
      description: "A frozen monthly snapshot is immutable. Review the numbers first.",
      confirmLabel: "Freeze Snapshot",
      destructive: false,
    }))) return;
    setFreezing(true);
    try {
      await apiJson("/api/delivery-truth/snapshots", {
        method: "POST",
        body: { month, clientId: clientId !== "ALL" ? clientId : undefined },
      });
      toast.success(`Immutable monthly snapshot frozen for ${month}`);
      qc.invalidateQueries({ queryKey: ["/api/delivery-truth/snapshots"] });
    } catch (err) {
      toast.error(errorMessage(err, "Failed to freeze snapshot"));
    } finally {
      setFreezing(false);
    }
  }

  async function exportMonthlyReportExcel() {
    if (!data || exporting) return;
    setExporting(true);
    try {
      await buildAndDownloadReport(data);
    } catch (err) {
      toast.error(errorMessage(err, "Could not build the Excel report"));
    } finally {
      setExporting(false);
    }
  }

  async function buildAndDownloadReport(report: DashboardData) {
    // ExcelJS is large; load it only when someone exports.
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = "AGENCY OS AgencyOS";
    const s1 = wb.addWorksheet("Delivery Truth Summary");
    s1.columns = [{ header: "Metric", key: "k", width: 32 }, { header: "Count", key: "v", width: 16 }];
    Object.entries(report.kpis || {}).forEach(([k, v]) => s1.addRow({ k, v }));

    const s2 = wb.addWorksheet("Client Commitments");
    s2.columns = [
      { header: "Client", key: "clientName", width: 24 },
      { header: "Planned", key: "planned", width: 10 },
      { header: "Ideated", key: "ideated", width: 10 },
      { header: "Approved", key: "approved", width: 10 },
      { header: "Uploaded", key: "uploaded", width: 10 },
      { header: "Scheduled", key: "scheduled", width: 10 },
      { header: "Published", key: "published", width: 10 },
      { header: "Verified", key: "verified", width: 10 },
      { header: "Cancelled", key: "cancelled", width: 10 },
      { header: "Remaining", key: "remaining", width: 10 },
      { header: "Delivery %", key: "deliveryPct", width: 12 },
    ];
    (report.clientDeliveries || []).forEach((r) => s2.addRow(r));

    const s3 = wb.addWorksheet("Deliverables Detail");
    s3.columns = [
      { header: "Client", key: "clientName", width: 22 },
      { header: "Deliverable", key: "title", width: 28 },
      { header: "Format", key: "contentType", width: 12 },
      { header: "Ideation", key: "ideationStatus", width: 12 },
      { header: "Creative", key: "creativeStatus", width: 12 },
      { header: "Final File", key: "finalFileStatus", width: 12 },
      { header: "Publishing", key: "publishingStatus", width: 14 },
      { header: "Live URL", key: "liveUrl", width: 34 },
      { header: "Next Action", key: "nextAction", width: 36 },
      { header: "Owner", key: "responsibleName", width: 18 },
      { header: "Due Date", key: "dueDate", width: 14 },
    ];
    (report.deliverables || []).forEach((r) => s3.addRow(r));

    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    downloadBlob(blob, `Agency_Delivery_Truth_${month}.xlsx`);
  }

  const kpis: Record<string, number> = data?.kpis ?? {};
  const alerts = data?.alerts ?? [];
  const clientDeliveries = data?.clientDeliveries ?? [];
  const deliverables = data?.deliverables ?? [];

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-primary" /> Delivery Truth & Operations Control
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Approved ≠ Uploaded ≠ Scheduled ≠ Published. Real-time truth from ideation to verified live delivery.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-40 h-9 text-xs" />
          <Select value={clientId} onValueChange={setClientId}>
            <SelectTrigger aria-label="Client" className="w-44 h-9 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Clients</SelectItem>
              {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" className="gap-1.5 text-xs" onClick={exportMonthlyReportExcel} disabled={!data || exporting}>
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" /> {exporting ? "Exporting…" : "Export Report"}
          </Button>
          <Button size="sm" className="gap-1.5 text-xs" onClick={freezeSnapshot} disabled={freezing}>
            <Lock className="h-3.5 w-3.5" /> {freezing ? "Freezing…" : "Freeze Month Snapshot"}
          </Button>
        </div>
      </div>

      {!validMonth && (
        <div className="rounded-md border border-amber-300/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          Pick a month to load the dashboard.
        </div>
      )}
      {validMonth && isError && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
          <span className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Could not load the Delivery Truth dashboard: {errorMessage(error, "The server did not respond.")}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => refetch()}>Try again</Button>
        </div>
      )}

      {/* Hero Delivery Truth Numbers */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
        {[
          { label: "Total Planned", val: kpis.totalPlanned ?? 0, tone: "text-foreground" },
          { label: "Published & Verified", val: kpis.publishedAndVerified ?? 0, tone: "text-emerald-700 dark:text-emerald-400" },
          { label: "Approved, Awaiting Upload", val: kpis.approvedAwaitingUpload ?? 0, tone: "text-amber-700 dark:text-amber-400" },
          { label: "Uploaded, Awaiting Publish", val: kpis.uploadedAwaitingPublish ?? 0, tone: "text-sky-700 dark:text-sky-400" },
          { label: "Pending Reviews", val: kpis.pendingReviews ?? 0, tone: "text-violet-600 dark:text-violet-400" },
          { label: "Overdue / Scheduled Late", val: (kpis.scheduledOverdue ?? 0) + (kpis.overdueTasks ?? 0), tone: "text-destructive" },
        ].map((k) => (
          <Card key={k.label}>
            <CardContent className="p-4">
              <div className={`text-2xl font-bold ${k.tone}`}>{k.val}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{k.label}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ATTENTION REQUIRED */}
      <Card className="border-amber-500/30">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-4 w-4" /> ATTENTION REQUIRED ({alerts.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Automated bottlenecks: approved-awaiting-upload, uploaded-awaiting-publish, missing references, missing live URLs, and overdue items.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-6 text-center text-xs text-muted-foreground">Scanning operational truth…</div>
          ) : alerts.length === 0 ? (
            <div className="py-6 text-center text-xs text-emerald-700 dark:text-emerald-400 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="h-4 w-4" /> Zero bottlenecks detected for {month}.
            </div>
          ) : (
            <div className="divide-y max-h-72 overflow-y-auto">
              {alerts.map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge variant={a.severity === "CRITICAL" ? "destructive" : "secondary"} className="text-xs">
                        {a.category.replace(/_/g, " ")}
                      </Badge>
                      <span className="font-semibold truncate">{a.title}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {a.subtitle} • Owner: <strong>{a.responsibleName}</strong> {a.dueDate ? `• Due: ${a.dueDate}` : ""}
                    </div>
                  </div>
                  <Link href={a.actionUrl}>
                    <Button size="sm" variant="outline" className="h-7 text-xs gap-1 shrink-0">
                      Open <ArrowUpRight className="h-3 w-3" />
                    </Button>
                  </Link>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Per-Client Commitment Progress */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Client Monthly Delivery Commitments ({month})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-2 px-2 text-left">Client</th>
                  <th className="py-2 px-2 text-right">Planned</th>
                  <th className="py-2 px-2 text-right">Ideated</th>
                  <th className="py-2 px-2 text-right">Approved</th>
                  <th className="py-2 px-2 text-right">Uploaded</th>
                  <th className="py-2 px-2 text-right">Published</th>
                  <th className="py-2 px-2 text-right">Verified</th>
                  <th className="py-2 px-2 text-right">Remaining</th>
                  <th className="py-2 px-2 text-right">Health</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {clientDeliveries.map((c) => (
                  <tr key={c.clientId} className="hover:bg-muted/20">
                    <td className="py-2 px-2 font-semibold">{c.clientName}</td>
                    <td className="py-2 px-2 text-right font-mono">{c.planned}</td>
                    <td className="py-2 px-2 text-right font-mono">{c.ideated}</td>
                    <td className="py-2 px-2 text-right font-mono">{c.approved}</td>
                    <td className="py-2 px-2 text-right font-mono">{c.uploaded}</td>
                    <td className="py-2 px-2 text-right font-mono font-bold text-primary">{c.published}</td>
                    <td className="py-2 px-2 text-right font-mono text-emerald-700 dark:text-emerald-400">{c.verified}</td>
                    <td className="py-2 px-2 text-right font-mono">{c.remaining}</td>
                    <td className="py-2 px-2 text-right">
                      {c.atRisk ? (
                        <Badge variant="destructive" className="text-xs">At Risk ({c.deliveryPct}%)</Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs">{c.deliveryPct}%</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Deliverable Truth Cards */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Deliverable Truth Tracker ({deliverables.length})</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {deliverables.slice(0, DELIVERABLE_CARD_LIMIT).map((d) => (
            <div key={d.id} className="border rounded-lg p-3 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold truncate">{d.clientName} — {d.title}</div>
                <Badge variant="outline" className="text-xs">{d.contentType}</Badge>
              </div>
              <div className="grid grid-cols-5 gap-1.5 text-xs text-center">
                <div className="p-1.5 rounded bg-muted/40"><div>Ideation</div><strong>{d.ideationStatus}</strong></div>
                <div className="p-1.5 rounded bg-muted/40"><div>Creative</div><strong>{d.creativeStatus}</strong></div>
                <div className="p-1.5 rounded bg-muted/40"><div>Final File</div><strong>{d.finalFileStatus}</strong></div>
                <div className="p-1.5 rounded bg-muted/40"><div>Publishing</div><strong>{d.publishingStatus}</strong></div>
                <div className="p-1.5 rounded bg-muted/40"><div>Live URL</div><strong>{d.liveUrlStatus}</strong></div>
              </div>
              <div className="text-xs bg-primary/5 border border-primary/20 rounded px-2.5 py-1.5">
                <strong>Next action:</strong> {d.nextAction}
              </div>
              <div className="text-xs text-muted-foreground flex justify-between">
                <span>Responsible: <strong>{d.responsibleName}</strong></span>
                <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {d.dueDate || "No date"}</span>
              </div>
            </div>
          ))}
          {deliverables.length > DELIVERABLE_CARD_LIMIT && (
            <p className="md:col-span-2 text-center text-xs text-muted-foreground">
              Showing the first {DELIVERABLE_CARD_LIMIT} of {deliverables.length} deliverables. The Excel export lists all of them.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Immutable Monthly Snapshots Archive */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Camera className="h-4 w-4 text-primary" /> Historical Monthly Snapshots ({snapshots.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Frozen operational snapshots preserve historical monthly truth even if tasks are edited in later months.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {snapshotsFailed ? (
            <div className="text-xs text-destructive py-3">
              Could not load snapshots: {errorMessage(snapshotsError, "The server did not respond.")}
            </div>
          ) : snapshots.length === 0 ? (
            <div className="text-xs text-muted-foreground py-3">No snapshots frozen for {month} yet.</div>
          ) : (
            <div className="space-y-2">
              {snapshots.map((s) => (
                <div key={s.id} className="flex items-center justify-between border rounded-md px-3 py-2 text-xs">
                  <div>
                    <strong>Snapshot {s.month}</strong>
                    <span className="text-muted-foreground ml-2">
                      Captured {new Date(s.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                    </span>
                  </div>
                  <div className="font-mono text-xs">
                    Planned: {s.snapshotJson?.kpis?.totalPlanned ?? 0} • Verified: {s.snapshotJson?.kpis?.publishedAndVerified ?? 0}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
