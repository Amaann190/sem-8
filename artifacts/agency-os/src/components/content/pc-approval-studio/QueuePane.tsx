import { AlertTriangle, Check, CheckSquare, ChevronLeft, ChevronRight, Clock, FileText, Search, Square } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currentMonthIST } from "@/lib/ist";
import { cn } from "@/lib/utils";
import { PLATFORM_ICON } from "../content-constants";
import { formatMonthKey } from "./format-date";
import { statusBadge } from "./status-display";
import { useStudio } from "./studio-context";
import {
  approvalGate,
  countPostsInMonth,
  dateKeyOf,
  isApprovalDue,
  isOverdueApproval,
  shiftMonth,
} from "./studio-logic";
import type { StudioFilters } from "./use-studio-filters";
import { clickable } from "@/lib/a11y";

interface Props {
  filters: StudioFilters;
  /** Checked posts that are visible and still approvable. */
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onClearSelection: () => void;
}

/** Left pane: month navigator, stage filters, search, the post queue and the batch-approve bar. */
export function QueuePane({ filters, selectedIds, onToggleSelect, onClearSelection }: Props) {
  const { posts, clients, activePost, setSelectedPostId, isManagerOrAdmin, isSubmitting, actions } = useStudio();
  const {
    availableMonths, selectedMonth, setSelectedMonth, stageFilter, setStageFilter, clientFilter, setClientFilter,
    platformFilter, setPlatformFilter, searchQuery, setSearchQuery, filteredPosts, counts,
  } = filters;
  // The picked month must be selectable even when it has no posts yet (e.g. the empty current month).
  const monthOptions = selectedMonth !== "ALL" && !availableMonths.includes(selectedMonth)
    ? [selectedMonth, ...availableMonths]
    : availableMonths;

  return (
    <aside className="w-72 sm:w-80 shrink-0 border-r bg-card/30 flex flex-col justify-between overflow-hidden">
      {/* Filter Stage Tabs */}
      <div className="p-2.5 border-b space-y-2 shrink-0 bg-background/50">
        {/* Month Navigator Header (Month-Wise View) */}
        <div className="flex items-center justify-between bg-muted/70 p-1 rounded-lg border text-xs">
          <Button aria-label="Previous Month"
            size="icon"
            variant="ghost"
            className="h-6 w-6 shrink-0 hover:bg-muted"
            onClick={() => setSelectedMonth(shiftMonth(selectedMonth === "ALL" ? currentMonthIST() : selectedMonth, -1))}
            title="Previous Month"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>

          <Select value={selectedMonth} onValueChange={setSelectedMonth}>
            <SelectTrigger aria-label="Month" className="h-6 text-xs font-bold border-0 bg-transparent shadow-none px-2 focus:ring-0 text-center justify-center">
              <SelectValue placeholder="Month" />
            </SelectTrigger>
            <SelectContent>
              {monthOptions.map((m) => (
                <SelectItem key={m} value={m} className="text-xs">
                  📅 {formatMonthKey(m, "MMMM yyyy")} ({countPostsInMonth(posts, m)} posts)
                </SelectItem>
              ))}
              <SelectItem value="ALL" className="text-xs font-semibold">🌐 All Months Together ({posts.length})</SelectItem>
            </SelectContent>
          </Select>

          <Button aria-label="Next Month"
            size="icon"
            variant="ghost"
            className="h-6 w-6 shrink-0 hover:bg-muted"
            onClick={() => setSelectedMonth(shiftMonth(selectedMonth === "ALL" ? currentMonthIST() : selectedMonth, 1))}
            title="Next Month"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* Stage filter vertical list */}
        <div className="space-y-0.5">
          {[
            { key: "ALL", label: "All Content", count: counts.all, icon: "📋", activeClass: "bg-primary/10 text-primary font-bold border-l-2 border-primary" },
            { key: "NEEDS_APPROVAL", label: "Needs Review", count: counts.needsReview, icon: "🔔", activeClass: "bg-amber-500/10 text-amber-700 dark:text-amber-300 font-bold border-l-2 border-amber-500" },
            { key: "REVISIONS", label: "Revisions", count: counts.revisions, icon: "⚠️", activeClass: "bg-rose-500/10 text-rose-700 dark:text-rose-300 font-bold border-l-2 border-rose-500" },
            { key: "IDEATION_SHOOT", label: "Shoot Briefs", count: counts.shootBriefs, icon: "🎥", activeClass: "bg-blue-500/10 text-blue-700 dark:text-blue-300 font-bold border-l-2 border-blue-500" },
            { key: "EDITING", label: "In Editing", count: counts.editing, icon: "✂️", activeClass: "bg-purple-500/10 text-purple-700 dark:text-purple-300 font-bold border-l-2 border-purple-500" },
            { key: "APPROVED_SCHEDULED", label: "Approved & Scheduled", count: counts.approvedScheduled, icon: "✅", activeClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold border-l-2 border-emerald-500" },
          ].map((st) => {
            const isActive = stageFilter === st.key;
            return (
              <button
                key={st.key}
                type="button"
                onClick={() => setStageFilter(st.key)}
                className={cn(
                  "w-full px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center justify-between text-left",
                  isActive
                    ? st.activeClass
                    : "hover:bg-muted/70 text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="flex items-center gap-2 truncate">
                  <span className="text-xs">{st.icon}</span>
                  <span className="truncate">{st.label}</span>
                </span>
                <span className={cn("text-xs px-1.5 py-0.2 rounded-full font-bold", isActive ? "bg-background/80" : "bg-muted text-muted-foreground")}>
                  {st.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Quick Filter Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-0.5">
          <Select value={clientFilter} onValueChange={setClientFilter}>
            <SelectTrigger aria-label="All Clients" className="h-7 text-xs bg-background"><SelectValue placeholder="All Clients" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Clients</SelectItem>
              {clients.map(c => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
            </SelectContent>
          </Select>

          <Select value={platformFilter} onValueChange={setPlatformFilter}>
            <SelectTrigger aria-label="All Platforms" className="h-7 text-xs bg-background"><SelectValue placeholder="All Platforms" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Platforms</SelectItem>
              <SelectItem value="INSTAGRAM">Instagram</SelectItem>
              <SelectItem value="YOUTUBE">YouTube</SelectItem>
              <SelectItem value="LINKEDIN">LinkedIn</SelectItem>
              <SelectItem value="FACEBOOK">Facebook</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Search within queue */}
        <div className="relative pt-0.5">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input aria-label="Search queue"
            placeholder="Search queue..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-7 text-xs pl-8 bg-background"
          />
        </div>
      </div>

      {/* Queue List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {filteredPosts.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground text-xs">
            <FileText className="h-8 w-8 mx-auto mb-2 opacity-30" />
            No posts in this queue stage.
          </div>
        ) : (
          filteredPosts.map((p) => {
            const isSelected = p.id === activePost?.id;
            const isChecked = selectedIds.includes(p.id);
            const canSelect = isManagerOrAdmin && approvalGate(p).ok;
            const statusCfg = statusBadge(p.status);

            return (
              <div
                key={p.id}
                {...clickable(() => setSelectedPostId(p.id))}
                className={cn(
                  "p-2.5 rounded-lg border text-left cursor-pointer transition-all relative group flex gap-2.5 items-start",
                  isSelected
                    ? "bg-primary/10 border-primary shadow-2xs text-foreground"
                    : "bg-card/70 border-border/70 hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                )}
              >
                {/* Checkbox for batch approval (only posts that are In Review can be approved) */}
                {canSelect ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(p.id);
                    }}
                    className="mt-0.5 text-muted-foreground hover:text-primary shrink-0"
                    aria-label={isChecked ? "Deselect for batch approval" : "Select for batch approval"}
                  >
                    {isChecked ? <CheckSquare className="h-4 w-4 text-primary" /> : <Square className="h-4 w-4 opacity-50 group-hover:opacity-100" />}
                  </button>
                ) : (
                  <span className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider truncate">
                      {p.clientName || "Agency OS Client"}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {PLATFORM_ICON[p.platform || "INSTAGRAM"]}
                      <Badge variant="secondary" className={cn("text-xs px-1 py-0 font-semibold", statusCfg.className)}>
                        {statusCfg.label}
                      </Badge>
                    </div>
                  </div>

                  <h4 className={cn("text-xs font-bold leading-snug truncate", isSelected ? "text-primary" : "text-foreground")}>
                    {p.title || p.conceptHook || "Untitled Post"}
                  </h4>

                  <div className="flex items-center justify-between gap-1 mt-1.5 text-xs text-muted-foreground">
                    <span>{p.format || p.contentType || "Reel"}</span>
                    <span>{dateKeyOf(p.scheduledAt) ?? (p.shootDate ? `Shoot: ${p.shootDate}` : "Unscheduled")}</span>
                  </div>

                  {isOverdueApproval(p) ? (
                    <div className="mt-1 flex items-center gap-1 text-xs font-bold text-rose-700 dark:text-rose-300 bg-rose-500/15 px-1.5 py-0.5 rounded border border-rose-500/30">
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0 text-rose-700 dark:text-rose-400" />
                      <span>⚠️ Overdue Approval</span>
                    </div>
                  ) : isApprovalDue(p) ? (
                    <div className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded border border-amber-500/30">
                      <Clock className="h-2.5 w-2.5 shrink-0 text-amber-700 dark:text-amber-400" />
                      <span>Manager Approval Due (≤ 2d)</span>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Multi-Select Sticky Batch Bar */}
      {selectedIds.length > 0 && (
        <div className="p-3 border-t bg-primary/10 flex items-center justify-between gap-2 shrink-0">
          {isManagerOrAdmin ? (
            <Button size="sm" onClick={() => actions.batchApprove(selectedIds, onClearSelection)} disabled={isSubmitting} className="h-8 flex-1 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white">
              <Check className="h-3.5 w-3.5 mr-1" /> Approve Selected ({selectedIds.length})
            </Button>
          ) : (
            <div className="flex-1 text-xs text-muted-foreground flex items-center gap-1.5 font-medium px-2 py-1 bg-muted/70 rounded border border-border">
              <span>🔒 Manager approval required</span>
            </div>
          )}
          <Button size="sm" variant="outline" onClick={onClearSelection} className="h-8 text-xs">
            Clear
          </Button>
        </div>
      )}
    </aside>
  );
}
