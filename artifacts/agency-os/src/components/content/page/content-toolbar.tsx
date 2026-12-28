import { format, addMonths, subMonths } from "date-fns";
import { Check, ChevronLeft, ChevronRight, Copy, FileText, CheckCircle2, Clock, AlertTriangle, Link2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { startOfMonthIST } from "./month";
import type { ClientChoice, StatusFilter } from "./types";

export const STATUS_FILTER_CHIPS: Array<{ id: StatusFilter; label: string }> = [
  { id: "ALL", label: "All Statuses" },
  { id: "PENDING", label: "In Production" },
  { id: "APPROVED", label: "Approved / Scheduled" },
  { id: "PUBLISHED", label: "Posted ✓" },
  { id: "REVISION", label: "Needs Revision" },
];

export interface StatChip {
  label: string;
  value: number;
  accent: string;
}

const STAT_ICONS = [FileText, CheckCircle2, Clock, AlertTriangle];

export function StatChips({ chips }: { chips: StatChip[] }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {chips.map(({ label, value, accent }, i) => {
        const Icon = STAT_ICONS[i] ?? FileText;
        return (
          <div key={label} className={cn("bg-card border border-l-[3px] rounded-xl p-4 scale-hover shadow-xs", accent)}>
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
                <p className="text-2xl font-bold font-heading mt-1">{value}</p>
              </div>
              <div className="p-2 rounded-xl bg-primary/10 text-primary shrink-0"><Icon className="h-4 w-4" /></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface ShareChip {
  id: string;
  label?: string | null;
  shareToken?: string | null;
}

export function ShareLinkChips({
  shares, copiedShareId, onCopy,
}: {
  shares: ShareChip[];
  copiedShareId: string | null;
  onCopy: (shareToken: string | null | undefined, shareId: string) => void;
}) {
  return (
  <div className="flex flex-wrap gap-2">
    {shares.map((share) => (
      <div key={share.id} className="flex items-center gap-2 bg-primary/5 border border-primary/20 rounded-lg px-3 py-1.5">
        <Link2 className="h-3.5 w-3.5 text-primary shrink-0" />
        <span className="text-xs text-muted-foreground truncate max-w-[200px]">{share.label}</span>
        <button aria-label="Copy share link"
          className="shrink-0 text-muted-foreground hover:text-primary transition-colors"
          onClick={() => onCopy(share.shareToken, share.id)}
        >
          {copiedShareId === share.id
            ? <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
    ))}
  </div>
  );
}

export function ClientMonthTabs({
  currentMonth, onMonthChange, showMonth, clients, activeClientId, onClientChange,
}: {
  /** Only the calendar is limited to one month; the list and grid show every post. */
  showMonth: boolean;
  currentMonth: Date;
  onMonthChange: (month: Date) => void;
  clients: ClientChoice[];
  activeClientId: string;
  onClientChange: (clientId: string) => void;
}) {
  return (
  <div className="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-none">
    {/* Month nav on the left */}
    {showMonth && <div className="flex items-center gap-1 bg-muted/50 rounded-lg px-2 py-1.5 shrink-0 mr-2">
      <button aria-label="Previous month" onClick={() => onMonthChange(subMonths(currentMonth, 1))} className="p-0.5 hover:text-primary">
        <ChevronLeft className="h-4 w-4" />
      </button>
      <span className="text-sm font-semibold min-w-28 text-center">{format(currentMonth, "MMMM yyyy")}</span>
      <button aria-label="Next month" onClick={() => onMonthChange(addMonths(currentMonth, 1))} className="p-0.5 hover:text-primary">
        <ChevronRight className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => onMonthChange(startOfMonthIST())}
        className="ml-1 px-1.5 py-0.5 text-xs font-semibold rounded bg-background border border-border hover:bg-accent text-muted-foreground hover:text-foreground"
        title="Jump to current month"
      >
        Today
      </button>
    </div>}

    <div className="flex items-center gap-1.5 flex-1 overflow-x-auto scrollbar-none">
      <button
        onClick={() => onClientChange("")}
        className={cn(
          "shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border",
          activeClientId === ""
            ? "bg-primary text-primary-foreground border-primary"
            : "bg-muted/50 border-transparent text-muted-foreground hover:text-foreground hover:bg-muted"
        )}
      >
        All Clients
      </button>
      {clients.map((client) => (
        <button
          key={client.id}
          onClick={() => onClientChange(client.id)}
          className={cn(
            "shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border whitespace-nowrap",
            activeClientId === client.id
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-muted/50 border-transparent text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          {client.companyName}
        </button>
      ))}
    </div>
  </div>
  );
}

export function StatusFilterChips({
  statusFilter, onStatusFilterChange,
}: {
  statusFilter: StatusFilter;
  onStatusFilterChange: (filter: StatusFilter) => void;
}) {
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {STATUS_FILTER_CHIPS.map((sf) => (
        <button
          key={sf.id}
          type="button"
          onClick={() => onStatusFilterChange(sf.id)}
          className={cn(
            "px-2.5 py-1 rounded-full text-xs font-medium border transition-colors",
            statusFilter === sf.id
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-card border-border text-muted-foreground hover:text-foreground hover:bg-muted/50"
          )}
        >
          {sf.label}
        </button>
      ))}
    </div>
  );
}
