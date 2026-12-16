import { Clock, Download, Film, RefreshCw, Sparkles, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { openAuthenticatedHtml } from "@/lib/secure-open";
import { useStudio } from "./studio-context";

interface Props {
  filteredCount: number;
  monthLabel: string;
  onFastTrack: () => void;
}

/** Top bar of the studio: title, hotkey legend, and the global actions. */
export function StudioToolbar({ filteredCount, monthLabel, onFastTrack }: Props) {
  const { activePost, isManagerOrAdmin, onRefresh, openScriptTemplate, actions, api } = useStudio();
  return (
    <div className="h-12 border-b bg-card/60 px-3 sm:px-4 flex items-center justify-between shrink-0 gap-2">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="flex items-center gap-1.5 shrink-0">
          <Film className="h-4 w-4 text-primary shrink-0" />
          <span className="font-bold text-xs sm:text-sm font-heading truncate">PC Approval Studio</span>
        </div>
        <Badge variant="outline" className="text-xs bg-primary/5 text-primary border-primary/20 shrink-0 whitespace-nowrap">
          {filteredCount} {filteredCount === 1 ? "Item" : "Items"} ({monthLabel})
        </Badge>
        <div className="hidden 2xl:flex items-center gap-1.5 text-xs text-muted-foreground whitespace-nowrap shrink-0 ml-1">
          <kbd className="bg-muted px-1.5 py-0.5 rounded border text-xs font-mono whitespace-nowrap">J / ↓</kbd> Next
          <kbd className="bg-muted px-1.5 py-0.5 rounded border text-xs font-mono ml-1 whitespace-nowrap">K / ↑</kbd> Prev
          <kbd className="bg-muted px-1.5 py-0.5 rounded border text-xs font-mono ml-1 whitespace-nowrap">Space</kbd> Play
          {isManagerOrAdmin && (
            <>
              <kbd className="bg-muted px-1.5 py-0.5 rounded border text-xs font-mono ml-1 whitespace-nowrap">A</kbd> Approve
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {/* 1-2 Day Approval Check & Notification Button */}
        <Button
          size="sm"
          variant="outline"
          onClick={actions.checkUpcomingApprovals}
            disabled={api.checkUpcoming.isPending}
          className="h-7 px-2 text-xs border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 font-medium"
          title="Scan upcoming posts within 1-2 days and notify managers for required approval"
        >
          <Clock className="h-3 w-3 text-amber-700 dark:text-amber-400 mr-1" />
          <span className="hidden sm:inline">Check 1-2d</span> Approvals
        </Button>

        {/* Fast-Track Batch Upload Button */}
        <Button
          size="sm"
          onClick={onFastTrack}
          className="h-7 px-2.5 text-xs bg-amber-700 hover:bg-amber-800 text-white font-semibold shadow-xs"
        >
          <Zap className="h-3 w-3 fill-current mr-1" /> Fast-Track Upload
        </Button>

        {/* AI Generator Button */}
        <Button
          size="sm"
          variant="outline"
          onClick={openScriptTemplate}
          className="h-7 px-2 text-xs border-primary/30 text-primary hover:bg-primary/5"
          disabled={!activePost}
        >
          <Sparkles className="h-3 w-3 text-primary mr-1" /> Script Template
        </Button>

        {/* Shoot Call Sheet PDF */}
        {activePost?.shootDate && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => openAuthenticatedHtml(`/api/content/shoot-sheet-pdf?date=${encodeURIComponent(activePost.shootDate || "")}&clientId=${encodeURIComponent(activePost.clientId || "")}`, "Shoot Sheet")}
            className="h-7 px-2 text-xs"
          >
            <Download className="h-3 w-3 mr-1" /> Call Sheet
          </Button>
        )}

        <Button aria-label="Refresh Studio" size="icon" variant="ghost" className="h-7 w-7" onClick={onRefresh} title="Refresh Studio">
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
