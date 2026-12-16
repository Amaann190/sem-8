import React from "react";
import { Calendar, Camera, Check, ChevronRight, Columns, Eye, FileText, Film, Grid, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BriefPanel } from "./BriefPanel";
import { ComparePanel } from "./ComparePanel";
import { GridPanel } from "./GridPanel";
import { PlayerPanel } from "./PlayerPanel";
import { ShotsPanel } from "./ShotsPanel";
import { useStudio } from "./studio-context";
import { getStageStep } from "./studio-logic";

/** Centre pane: pipeline stepper, view switcher and the active view (canvas, script, shots, compare, grid). */
export function CenterPane() {
  const { activePost, centerMode, setCenterMode, actions } = useStudio();
  // Pipeline stage index (0 to 4)
  const activeStep = getStageStep(activePost?.status || "IDEA");

  return (
    <main className="flex-1 flex flex-col overflow-hidden bg-muted/20">
      {/* Top Interactive Pipeline Stepper & Mode Switcher */}
      <div className="p-2 sm:p-2.5 border-b bg-card/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
        {/* Stepper */}
        <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap">
          {[
            { label: "1. Idea", statusKey: "IDEA", icon: <FileText className="h-3 w-3" /> },
            { label: "2. Shoot", statusKey: "SHOOTING", icon: <Camera className="h-3 w-3" /> },
            { label: "3. Edit", statusKey: "PRODUCTION", icon: <Scissors className="h-3 w-3" /> },
            { label: "4. Review", statusKey: "IN_REVIEW", icon: <Eye className="h-3 w-3" /> },
            { label: "5. Scheduled", statusKey: "SCHEDULED", icon: <Calendar className="h-3 w-3" /> },
          ].map((step, idx) => {
            const isPassed = idx < activeStep;
            const isCurrent = idx === activeStep;

            return (
              <React.Fragment key={step.label}>
                <button
                  type="button"
                  onClick={() => actions.moveToStep(step.statusKey)}
                  className={cn(
                    "flex items-center gap-1 px-2 py-1 rounded text-[11px] transition-all font-medium",
                    isCurrent
                      ? "bg-primary text-primary-foreground font-bold shadow-xs"
                      : isPassed
                      ? "text-emerald-600 dark:text-emerald-400 font-semibold hover:bg-emerald-500/10"
                      : "text-muted-foreground opacity-60 hover:opacity-100"
                  )}
                >
                  {isPassed ? <Check className="h-3 w-3 text-emerald-500" /> : step.icon}
                  <span>{step.label}</span>
                </button>
                {idx < 4 && <ChevronRight className="h-3 w-3 text-muted-foreground/30 shrink-0" />}
              </React.Fragment>
            );
          })}
        </div>

        {/* View Sub-Mode Switcher */}
        <div className="flex items-center gap-0.5 bg-muted p-0.5 rounded-lg shrink-0">
          <Button
            size="sm"
            variant={centerMode === "PLAYER" ? "default" : "ghost"}
            onClick={() => setCenterMode("PLAYER")}
            className="h-6 text-[11px] px-2 font-medium"
          >
            <Film className="h-3 w-3 mr-1" /> Canvas
          </Button>
          <Button
            size="sm"
            variant={centerMode === "BRIEF" ? "default" : "ghost"}
            onClick={() => setCenterMode("BRIEF")}
            className="h-6 text-[11px] px-2 font-medium"
          >
            <FileText className="h-3 w-3 mr-1" /> Script & Hook
          </Button>
          <Button
            size="sm"
            variant={centerMode === "SHOTS" ? "default" : "ghost"}
            onClick={() => setCenterMode("SHOTS")}
            className="h-6 text-[11px] px-2 font-medium"
          >
            <Camera className="h-3 w-3 mr-1" /> Shot List
          </Button>
          <Button
            size="sm"
            variant={centerMode === "COMPARE" ? "default" : "ghost"}
            onClick={() => setCenterMode("COMPARE")}
            className="h-6 text-[11px] px-2 font-medium"
          >
            <Columns className="h-3 w-3 mr-1" /> Compare
          </Button>
          <Button
            size="sm"
            variant={centerMode === "GRID" ? "default" : "ghost"}
            onClick={() => setCenterMode("GRID")}
            className="h-6 text-[11px] px-2 font-medium"
          >
            <Grid className="h-3 w-3 mr-1" /> 3×3 Grid
          </Button>
        </div>
      </div>

      {/* Center Pane Content Area */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 flex flex-col items-center justify-center">
        {!activePost ? (
          <div className="text-center text-muted-foreground text-xs py-16">
            <Film className="h-10 w-10 mx-auto mb-2 opacity-30" />
            Select a post from the queue to inspect and approve.
          </div>
        ) : centerMode === "PLAYER" ? (
          <PlayerPanel />
        ) : centerMode === "BRIEF" ? (
          <BriefPanel />
        ) : centerMode === "SHOTS" ? (
          <ShotsPanel />
        ) : centerMode === "COMPARE" ? (
          <ComparePanel />
        ) : (
          <GridPanel />
        )}
      </div>
    </main>
  );
}
