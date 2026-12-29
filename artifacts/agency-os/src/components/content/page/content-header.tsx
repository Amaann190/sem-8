import { SearchBar } from "@/components/common/SearchBar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Film, LayoutGrid, Plus, Printer, Share2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ContentView } from "./types";

interface Props {
  view: ContentView;
  canManage: boolean;
  activeClientId: string;
  activeClientName?: string;
  postCount: number;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  autoAssigning: boolean;
  onSetView: (view: ContentView) => void;
  onShare: () => void;
  onPrint: () => void;
  onAutoAssign: () => void;
  onAdd: () => void;
}

export function ContentHeader({
  view, canManage, activeClientId, activeClientName, postCount, searchQuery, onSearchChange,
  autoAssigning, onSetView, onShare, onPrint, onAutoAssign, onAdd,
}: Props) {
  return (
    <>
  {(view === "studio" && canManage) ? (
    <div className="flex items-center justify-between flex-wrap gap-2 shrink-0 px-1">
      <div className="flex items-center gap-2">
        <h1 className="text-lg font-bold font-heading flex items-center gap-2">
          <Film className="h-5 w-5 text-primary" />
          <span>PC Approval & Production Studio</span>
        </h1>
        <Badge variant="outline" className="text-xs bg-muted/50">
          {activeClientId ? activeClientName : "All Clients"} • {postCount} Posts
        </Badge>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        {/* View toggle */}
        <div className="flex items-center gap-1 bg-muted rounded-lg p-0.5">
          <button
            onClick={() => onSetView("studio")}
            className="px-2.5 py-1 rounded-md text-xs font-semibold bg-primary text-primary-foreground shadow-xs flex items-center gap-1.5"
          >
            <Film className="h-3.5 w-3.5" /> Studio
          </button>
          <button
            onClick={() => onSetView("calendar")}
            className="px-2.5 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >Calendar</button>
          <button
            onClick={() => onSetView("grid")}
            className="px-2.5 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
          >
            <LayoutGrid className="h-3 w-3" /> Grid
          </button>
          <button
            onClick={() => onSetView("list")}
            className="px-2.5 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >List</button>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs border-primary/30 text-primary hover:bg-primary/10"
          onClick={onShare}
        >
          <Share2 className="h-3.5 w-3.5" />
          Share Calendar
        </Button>
        {canManage && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10"
              onClick={onAutoAssign}
              disabled={autoAssigning}
              title="Auto-assign unassigned posts: Graphics -> designer 1, Videos -> Editor 1/2/3 (or Shoot Editor 1/2 if not on shoot), due 3 days prior"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {autoAssigning ? "Assigning..." : "Auto-Assign Month"}
            </Button>
            <Button onClick={onAdd} size="sm" className="h-8 gap-1.5 text-xs btn-micro-anim">
              <Plus className="h-3.5 w-3.5" /> Add Post
            </Button>
          </>
        )}
      </div>
    </div>
  ) : (
    <div className="flex items-center justify-between flex-wrap gap-2 shrink-0">
      <div>
        <h1 className="text-2xl font-bold font-heading">Content Calendar</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {activeClientId ? `${activeClientName} — ` : ""}{postCount} {view === "calendar" ? "posts this month" : "posts in pipeline"}
        </p>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <SearchBar placeholder="Search posts…" value={searchQuery} onChange={onSearchChange} />
        {/* View toggle */}
        <div className="flex items-center gap-1 bg-muted rounded-lg p-1">
          {canManage && (
            <button
              onClick={() => onSetView("studio")}
              className="px-2.5 py-1 rounded-md text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5"
            >
              <Film className="h-3.5 w-3.5" /> Studio
            </button>
          )}
          <button
            onClick={() => onSetView("calendar")}
            className={cn("px-2.5 py-1 rounded-md text-xs font-medium transition-colors", view === "calendar" ? "bg-card shadow-xs text-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}
          >Calendar</button>
          <button
            onClick={() => onSetView("grid")}
            className={cn("px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1", view === "grid" ? "bg-card shadow-xs text-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}
          >
            <LayoutGrid className="h-3 w-3" /> Grid Preview
          </button>
          <button
            onClick={() => onSetView("list")}
            className={cn("px-2.5 py-1 rounded-md text-xs font-medium transition-colors", view === "list" ? "bg-card shadow-xs text-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}
          >List</button>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs border-primary/30 text-primary hover:bg-primary/10"
          onClick={onShare}
        >
          <Share2 className="h-3.5 w-3.5" />
          Share Calendar
        </Button>
        <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={onPrint}>
          <Printer className="h-3.5 w-3.5" />
          Print
        </Button>
        {canManage && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-500/10"
              onClick={onAutoAssign}
              disabled={autoAssigning}
              title="Auto-assign unassigned posts: Graphics -> designer 1, Videos -> Editor 1/2/3 (or Shoot Editor 1/2 if not on shoot), due 3 days prior"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {autoAssigning ? "Assigning..." : "Auto-Assign Month"}
            </Button>
            <Button onClick={onAdd} size="sm" className="h-8 gap-1.5 text-xs btn-micro-anim">
              <Plus className="h-3.5 w-3.5" /> Add Post
            </Button>
          </>
        )}
      </div>
    </div>
  )}
    </>
  );
}
