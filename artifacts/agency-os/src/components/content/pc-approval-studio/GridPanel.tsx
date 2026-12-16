import { ChevronLeft, ChevronRight, Monitor, ShieldCheck, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { GridCanvas } from "./GridCanvas";
import { GridPhoneFrame } from "./GridPhoneFrame";
import { useStudio } from "./studio-context";
import { clientGridPosts } from "./studio-logic";

/** Centre view 5: the active post's client feed as a 3x3 grid, newest first, nine posts per page. */
export function GridPanel() {
  const { posts, activePost, grid } = useStudio();
  const { gridPage, setGridPage, deviceFrame, setDeviceFrame, showSafeZones, setShowSafeZones } = grid;
  if (!activePost) return null;

  const sortedClientGridPosts = clientGridPosts(posts, activePost);
  const totalGridPages = Math.max(1, Math.ceil(sortedClientGridPosts.length / 9));
  const displayedGridSlice = sortedClientGridPosts.slice(gridPage * 9, (gridPage + 1) * 9);

  return (
    <div className="w-full max-w-4xl flex flex-col items-center space-y-4">
      {/* Top Simulator Controls Toolbar */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2.5 bg-card/80 backdrop-blur-xs border rounded-xl p-2.5 shadow-xs">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center bg-muted/80 p-0.5 rounded-lg border text-xs">
            <button
              type="button"
              onClick={() => setDeviceFrame("PHONE")}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold transition-all",
                deviceFrame === "PHONE"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Smartphone className="h-3.5 w-3.5 text-primary" />
              <span>iPhone 16 Pro</span>
            </button>
            <button
              type="button"
              onClick={() => setDeviceFrame("CANVAS")}
              className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold transition-all",
                deviceFrame === "CANVAS"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Monitor className="h-3.5 w-3.5 text-primary" />
              <span>Studio Canvas</span>
            </button>
          </div>

          <Button
            type="button"
            variant={showSafeZones ? "default" : "outline"}
            size="sm"
            onClick={() => setShowSafeZones(!showSafeZones)}
            className={cn(
              "h-7 text-xs gap-1 px-2.5 transition-all",
              showSafeZones
                ? "bg-emerald-700 hover:bg-emerald-800 text-white"
                : "text-muted-foreground hover:text-foreground"
            )}
            title="Toggle 9:16 Safe Zone Overlay for captions & action buttons"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>9:16 Safe Zones</span>
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">
              {sortedClientGridPosts.length}
            </span>{" "}
            feed items
          </div>

          {totalGridPages > 1 && (
            <div className="flex items-center gap-1 bg-muted/80 p-0.5 rounded-lg border text-xs">
              <button aria-label="Previous 9 Posts"
                type="button"
                onClick={() => setGridPage((prev) => Math.max(0, prev - 1))}
                disabled={gridPage === 0}
                className="h-6 w-6 flex items-center justify-center rounded disabled:opacity-30 hover:bg-card transition-colors"
                title="Previous 9 Posts"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="text-xs font-semibold px-1.5 min-w-[2.5rem] text-center">
                {gridPage + 1} / {totalGridPages}
              </span>
              <button aria-label="Next 9 Posts"
                type="button"
                onClick={() => setGridPage((prev) => Math.min(totalGridPages - 1, prev + 1))}
                disabled={gridPage >= totalGridPages - 1}
                className="h-6 w-6 flex items-center justify-center rounded disabled:opacity-30 hover:bg-card transition-colors"
                title="Next 9 Posts"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {deviceFrame === "PHONE" ? (
        <GridPhoneFrame displayedGridSlice={displayedGridSlice} totalCount={sortedClientGridPosts.length} />
      ) : (
        <GridCanvas displayedGridSlice={displayedGridSlice} />
      )}
    </div>
  );
}
