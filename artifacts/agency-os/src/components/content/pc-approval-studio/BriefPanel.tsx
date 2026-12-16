import { FileText, Film, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStudio } from "./studio-context";
import { scenesOf } from "./types";

/** Centre view 2: hook and scene-by-scene script. */
export function BriefPanel() {
  const { activePost, openTeleprompter, openScriptTemplate } = useStudio();
  if (!activePost) return null;
  const scenes = scenesOf(activePost);

  return (
    <div className="w-full max-w-3xl space-y-4">
      {/* Visual & Verbal Hook */}
      <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[11px] font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
            🎯 3-Second Visual + Verbal Hook
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={openTeleprompter}
            className="h-6 text-[11px] gap-1 text-primary hover:bg-primary/10"
          >
            <Film className="h-3 w-3" /> Teleprompter Mode
          </Button>
        </div>
        <p className="text-sm font-semibold text-foreground">
          {activePost.conceptHook || "No hook defined yet. Use 'Script Template' in the top bar to insert a placeholder, or edit the post."}
        </p>
      </div>

      {/* Scene by Scene Script Table */}
      <div className="border rounded-xl bg-card overflow-hidden">
        <div className="p-3 border-b bg-muted/30 flex items-center justify-between">
          <span className="text-xs font-bold">🎬 Scene-by-Scene Script Breakdown</span>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">
              {scenes.length} Scenes
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={openScriptTemplate}
              className="h-6 text-[11px] text-primary"
            >
              <Sparkles className="h-3 w-3 mr-1" /> Insert Template
            </Button>
          </div>
        </div>
        {scenes.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b bg-muted/10 text-muted-foreground text-[10px] uppercase font-bold">
                  <th className="p-2.5 w-10 text-center">#</th>
                  <th className="p-2.5 w-24">Time</th>
                  <th className="p-2.5">Visual Direction</th>
                  <th className="p-2.5">Spoken Dialogue</th>
                  <th className="p-2.5">On-Screen Text</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {scenes.map((sc, idx) => (
                  <tr key={sc.id || idx} className="hover:bg-muted/30 transition-colors">
                    <td className="p-2.5 text-center font-bold text-muted-foreground">{sc.sceneNo || idx + 1}</td>
                    <td className="p-2.5 font-mono text-[11px] text-muted-foreground">{sc.timecode || "0:00"}</td>
                    <td className="p-2.5 font-medium text-foreground">{sc.visualDirection}</td>
                    <td className="p-2.5 text-muted-foreground italic">"{sc.spokenAudio}"</td>
                    <td className="p-2.5 font-bold text-primary">{sc.onScreenText || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-xs text-muted-foreground space-y-2">
            <FileText className="h-8 w-8 mx-auto opacity-40 text-muted-foreground" />
            <p>No structured script scenes yet.</p>
            <Button
              size="sm"
              onClick={openScriptTemplate}
              className="text-xs font-semibold"
            >
              <Sparkles className="h-3.5 w-3.5 mr-1" /> Insert Script Template
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
