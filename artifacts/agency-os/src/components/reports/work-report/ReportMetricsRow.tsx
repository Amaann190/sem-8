import { AlertTriangle, CheckCircle2, Clock, Edit3, FileText } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import type { countReportsByStatus } from "../report-status";

type Counts = ReturnType<typeof countReportsByStatus>;

function Metric({
  label,
  value,
  icon,
  tone,
  hover,
  className,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  tone: string;
  hover: string;
  className?: string;
}) {
  return (
    <Card className={`bg-card border-border shadow-xs ${hover} transition-all ${className ?? ""}`}>
      <CardContent className="p-5 flex items-center gap-4">
        <div className={`p-3 rounded-xl shrink-0 ${tone}`}>{icon}</div>
        <div>
          <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wider">{label}</p>
          <p className="text-2xl font-extrabold text-foreground mt-0.5">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export function ReportMetricsRow({ counts }: { counts: Counts }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
      <Metric label="Total Reports" value={counts.total} icon={<FileText className="h-6 w-6" />} tone="bg-primary/10 text-primary" hover="hover:border-primary/30" />
      <Metric label="Pending Review" value={counts.pendingReview} icon={<Clock className="h-6 w-6" />} tone="bg-blue-500/10 text-blue-600 dark:text-blue-400" hover="hover:border-blue-500/30" />
      <Metric label="Needs Changes" value={counts.needsChanges} icon={<AlertTriangle className="h-6 w-6" />} tone="bg-amber-500/10 text-amber-700 dark:text-amber-400" hover="hover:border-amber-500/30" />
      <Metric label="Approved" value={counts.approved} icon={<CheckCircle2 className="h-6 w-6" />} tone="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" hover="hover:border-emerald-500/30" />
      <Metric label="Drafts" value={counts.draft} icon={<Edit3 className="h-6 w-6" />} tone="bg-slate-500/10 text-slate-600 dark:text-slate-400" hover="hover:border-slate-500/30" className="col-span-2 sm:col-span-1" />
    </div>
  );
}
