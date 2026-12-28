import type { ComponentType } from "react";
import { useListScheduledCalls, getListScheduledCallsQueryKey } from "@workspace/api-client-react";
import type { Lead } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PhoneCall, AlertCircle, Clock, Phone, IndianRupee } from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { callBucket, type CallBucket } from "./lead-logic";

function callStatusBadge(status: CallBucket) {
  if (status === "OVERDUE") return <Badge className="text-xs px-1 py-0 bg-red-100 text-red-700 border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/30">Overdue</Badge>;
  if (status === "TODAY") return <Badge className="text-xs px-1 py-0 bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">Today</Badge>;
  return <Badge className="text-xs px-1 py-0 bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30">Upcoming</Badge>;
}

function Section({
  title, leads, icon: Icon, color, bucket, onEdit,
}: {
  title: string;
  leads: Lead[];
  icon: ComponentType<{ className?: string }>;
  color: string;
  bucket: CallBucket;
  onEdit: (lead: Lead) => void;
}) {
  if (leads.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className={cn("flex items-center gap-2 text-sm font-semibold", color)}>
        <Icon className="h-4 w-4" />
        <span>{title}</span>
        <Badge variant="secondary" className="text-xs">{leads.length}</Badge>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {leads.map((lead) => (
          <div
            key={lead.id}
            role="button"
            tabIndex={0}
            onClick={() => onEdit(lead)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onEdit(lead); } }}
            className="bg-card border border-border rounded-xl p-4 cursor-pointer hover:shadow-md transition-all hover:border-primary/30 group"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-sm truncate">{lead.title}</p>
                {lead.companyName && <p className="text-xs text-muted-foreground">{lead.companyName}</p>}
                {lead.contactName && <p className="text-xs text-muted-foreground">{lead.contactName}</p>}
              </div>
              {callStatusBadge(bucket)}
            </div>
            <div className={cn(
              "flex items-center gap-1.5 mt-2.5 text-xs font-medium",
              bucket === "OVERDUE" ? "text-red-600" : bucket === "TODAY" ? "text-amber-700 dark:text-amber-400" : "text-blue-600",
            )}>
              <Phone className="h-3.5 w-3.5" />
              {formatDateOnly(lead.nextCallDate)}
            </div>
            <div className="flex items-center justify-between mt-2">
              <Badge variant="outline" className="text-xs">{lead.stage?.replace(/_/g, " ")}</Badge>
              {(lead.value ?? 0) > 0 && (
                <span className="text-xs text-primary font-medium flex items-center gap-0.5">
                  <IndianRupee className="h-3 w-3" />
                  {(lead.value ?? 0).toLocaleString("en-IN")}
                </span>
              )}
            </div>
            {lead.description && <p className="text-xs text-muted-foreground mt-2 line-clamp-2">{lead.description}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Leads with a call scheduled, grouped by day (calendar days in IST, so the groups match the cards). */
export function SalesTasksTab({ onEdit }: { onEdit: (lead: Lead) => void }) {
  const { data, isLoading } = useListScheduledCalls({
    query: { queryKey: getListScheduledCallsQueryKey(), refetchInterval: 60000 },
  });

  if (isLoading) {
    return (
      <div className="space-y-3 mt-4">
        {[1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
      </div>
    );
  }

  // Nobody needs a call reminder for a deal that is already won or lost.
  const scheduled: Lead[] = (Array.isArray(data) ? data : []).filter((l: Lead) => l.stage !== "WON" && l.stage !== "LOST");
  if (scheduled.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
        <PhoneCall className="h-10 w-10 mb-3" />
        <p className="font-medium">No scheduled calls</p>
        <p className="text-sm mt-1">Set a call date on any lead to see it here</p>
      </div>
    );
  }

  const inBucket = (b: CallBucket) => scheduled.filter((l) => callBucket(l.nextCallDate) === b);
  return (
    <div className="space-y-6 mt-4">
      <Section title="Overdue Calls" leads={inBucket("OVERDUE")} icon={AlertCircle} color="text-red-600" bucket="OVERDUE" onEdit={onEdit} />
      <Section title="Call Today" leads={inBucket("TODAY")} icon={PhoneCall} color="text-amber-700 dark:text-amber-400" bucket="TODAY" onEdit={onEdit} />
      <Section title="Upcoming" leads={inBucket("UPCOMING")} icon={Clock} color="text-blue-600" bucket="UPCOMING" onEdit={onEdit} />
    </div>
  );
}
