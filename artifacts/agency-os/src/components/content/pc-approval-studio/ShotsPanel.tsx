import { Camera, CheckSquare, Download, Sparkles, Square } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { openAuthenticatedHtml } from "@/lib/secure-open";
import { cn } from "@/lib/utils";
import { useStudio } from "./studio-context";
import { shotKey } from "./types";

/** Centre view 3: on-set shot checklist. Ticks are saved in order, so quick clicks never overwrite each other. */
export function ShotsPanel() {
  const { activePost, actions, openScriptTemplate } = useStudio();
  if (!activePost) return null;
  const shotList = actions.shots.value;

  return (
    <div className="w-full max-w-3xl space-y-4">
      <div className="border rounded-xl bg-card overflow-hidden">
        <div className="p-3 border-b bg-muted/30 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-primary" />
            <span className="text-xs font-bold">🎥 On-Set Interactive Shot List</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-primary">
              {shotList.filter((sh) => sh.isCaptured).length} / {shotList.length} Captured
            </span>
            {activePost.shootDate && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openAuthenticatedHtml(`/api/content/shoot-sheet-pdf?date=${encodeURIComponent(activePost.shootDate || "")}&clientId=${encodeURIComponent(activePost.clientId || "")}`, "Shoot Sheet")}
                className="h-6 text-xs"
              >
                <Download className="h-3 w-3 mr-1" /> Call Sheet PDF
              </Button>
            )}
          </div>
        </div>
        <div className="p-3 space-y-2">
          {shotList.length > 0 ? (
            shotList.map((sh, idx) => ( <div key={shotKey(sh, idx)}
                className={cn(
                  "p-2.5 rounded-lg border flex items-center justify-between gap-3 text-xs transition-colors",
                  sh.isCaptured ? "bg-emerald-500/5 border-emerald-500/20" : "bg-card hover:bg-muted/50"
                )}
              >
                <div className="flex items-center gap-2.5 flex-1 min-w-0">
                  <button aria-label={sh.isCaptured ? "Mark shot as not captured" : "Mark shot as captured"}
                    type="button"
                    onClick={() => actions.toggleShotCaptured(shotKey(sh, idx))}
                    className="text-primary hover:scale-110 transition-transform shrink-0"
                  >
                    {sh.isCaptured ? <CheckSquare className="h-4 w-4 text-emerald-700 dark:text-emerald-400" /> : <Square className="h-4 w-4 text-muted-foreground" />}
                  </button>
                  <span className="font-bold shrink-0">Shot {sh.shotNumber}:</span>
                  <Badge variant="secondary" className="text-xs px-1.5 py-0 shrink-0 font-semibold">{sh.framing}</Badge>
                  <Badge variant="outline" className="text-xs px-1.5 py-0 shrink-0 font-semibold text-primary">{sh.cameraMovement}</Badge>
                  <span className={cn("truncate", sh.isCaptured && "line-through text-muted-foreground")}>{sh.description}</span>
                </div>
                <span className="text-xs font-mono text-muted-foreground shrink-0">{sh.bestTakeNote || "Take —"}</span>
              </div>
            ))
          ) : (
            <div className="p-8 text-center text-xs text-muted-foreground space-y-2">
              <Camera className="h-8 w-8 mx-auto opacity-40 text-muted-foreground" />
              <p>No shots in checklist yet.</p>
              <Button
                size="sm"
                onClick={openScriptTemplate}
                className="text-xs font-semibold"
              >
                <Sparkles className="h-3.5 w-3.5 mr-1" /> Insert Shot-List Template
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
