import { Camera, Check, FileText, Scissors } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ApprovalCard } from "./ApprovalCard";
import { revisionGate } from "../post-moves";
import { useStudio } from "./studio-context";
import { formatClock } from "./studio-logic";
import { commentsOf } from "./types";

/** Right pane: approval, pre-flight QC, revision routing, role assignments and the proofing timeline. */
export function DecisionPane() {
  const { activePost, users, draft, actions, isSubmitting, player } = useStudio();
  const { revisionNote, setRevisionNote, pendingPin } = draft;
  const { seek } = player;
  const comments = commentsOf(activePost);
  const revision = activePost ? revisionGate(activePost) : null;

  return (
    <aside className="w-80 sm:w-88 shrink-0 border-l bg-card/40 flex flex-col justify-between overflow-y-auto p-3 sm:p-3.5 space-y-3">
      {!activePost ? (
        <div className="text-center py-20 text-muted-foreground text-xs">No post selected</div>
      ) : (
        <>
          {/* Sticky 2-Step Approval Decision Card (Manager First, Then Client) */}
          <ApprovalCard />

          {/* Pre-Flight Quality Check (QC) Bar */}
          <div className="border rounded-xl p-3 bg-background/50 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Pre-Flight QC Bar</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={actions.passAllQc}
            className="h-5 text-xs px-1.5 text-primary hover:bg-primary/10 font-bold"
          >
            Pass All
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {[
            { key: "hookChecked", label: "Hook (3s)" },
            { key: "brandGuidelinesMatched", label: "Brand Style" },
            { key: "subtitlesVerified", label: "Subtitles/Typos" },
            { key: "safeZoneChecked", label: "Reel Safe Zone" },
            { key: "audioBalanced", label: "Audio Mix" },
            { key: "ctaIncluded", label: "Clear CTA" },
          ].map((qc) => {
            const isChecked = Boolean(actions.qc.value[qc.key]);
            return (
              <button
                key={qc.key}
                type="button"
                onClick={() => actions.toggleQcItem(qc.key)}
                className={cn(
                  "flex items-center gap-1.5 px-2 py-1 rounded text-xs font-medium border text-left transition-colors",
                  isChecked
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold"
                    : "bg-card border-border/70 text-muted-foreground hover:bg-muted"
                )}
              >
                {isChecked ? <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400 shrink-0" /> : <div className="h-2 w-2 rounded-full bg-muted-foreground/30 shrink-0" />}
                <span className="truncate">{qc.label}</span>
              </button>
            );
          })}
        </div>
      </div>

          {/* Smart Revision Routing Box with 1-Click Feedback Chips */}
      <div className="border rounded-xl p-3 bg-background/50 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">
            Request Changes & Route
          </span>
          {pendingPin && (
            <span className="text-xs bg-rose-500/10 text-rose-700 dark:text-rose-400 px-1.5 py-0.5 rounded font-bold">
              Pin @ {formatClock(pendingPin.timeSec)}
            </span>
          )}
        </div>

        {/* 1-Click Preset Feedback Chips */}
        <div className="flex flex-wrap gap-1">
          {[
            "Tighten 3s Hook",
            "Fix Subtitle Typo",
            "Reel Safe Zone",
            "Audio Level",
            "Color Grade",
            "Add Clear CTA",
          ].map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setRevisionNote(prev => prev ? `${prev}, ${chip}` : chip)}
              className="text-xs px-1.5 py-0.5 rounded bg-muted hover:bg-primary/10 hover:text-primary transition-colors border border-border/50 text-muted-foreground"
            >
              + {chip}
            </button>
          ))}
        </div>

        <Textarea aria-label="Review feedback notes"
          placeholder="Type feedback notes (Click video to auto-insert exact timestamp @00:14)..."
          value={revisionNote}
          onChange={(e) => setRevisionNote(e.target.value)}
          className="text-xs h-18 resize-none bg-card"
        />

        <div className="space-y-1.5 pt-0.5">
          <span className="text-xs font-medium text-muted-foreground">Route Revision Directly To:</span>
          <div className="grid grid-cols-3 gap-1">
            <Button
              size="sm"
              variant="outline"
              onClick={() => actions.routeRevision("EDITOR")}
              disabled={isSubmitting || !revision?.ok}
              className="h-7 text-xs px-1 border-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-medium"
            >
              <Scissors className="h-3 w-3 mr-1" /> Editor
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => actions.routeRevision("VIDEOGRAPHER")}
              disabled={isSubmitting || !revision?.ok}
              className="h-7 text-xs px-1 border-orange-300 hover:bg-orange-50 dark:hover:bg-orange-950/40 text-orange-700 dark:text-orange-300 font-medium"
            >
              <Camera className="h-3 w-3 mr-1" /> Reshoot
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => actions.routeRevision("STRATEGIST")}
              disabled={isSubmitting || !revision?.ok}
              className="h-7 text-xs px-1 border-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium"
            >
              <FileText className="h-3 w-3 mr-1" /> Script Fix
            </Button>
          </div>
          {revision?.reason && <p className="text-xs text-muted-foreground">{revision.reason}</p>}
        </div>
      </div>

          {/* Team Assignees & Handoff Card */}
      <div className="border rounded-xl p-3 bg-background/50 space-y-2.5">
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Role Assignments</span>
        <div className="space-y-2 text-xs">
          <Field label="Strategist / Scriptwriter:" className="space-y-1" labelClassName="text-xs font-normal text-muted-foreground">
            <Select
              value={activePost.ideationAssignedTo || "UNASSIGNED"}
              onValueChange={(v: string) => actions.assignRole("ideationAssignedTo", v)}
            >
              <SelectTrigger className="h-7 text-xs bg-card"><SelectValue placeholder="Assign Strategist" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                {users.map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Videographer (Shoot):" className="space-y-1" labelClassName="text-xs font-normal text-muted-foreground">
            <Select
              value={activePost.videographerId || "UNASSIGNED"}
              onValueChange={(v: string) => actions.assignRole("videographerId", v)}
            >
              <SelectTrigger className="h-7 text-xs bg-card"><SelectValue placeholder="Assign Videographer" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                {users.map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Video Editor / Designer:" className="space-y-1" labelClassName="text-xs font-normal text-muted-foreground">
            <Select
              value={activePost.editorId || "UNASSIGNED"}
              onValueChange={(v: string) => actions.assignRole("editorId", v)}
            >
              <SelectTrigger className="h-7 text-xs bg-card"><SelectValue placeholder="Assign Editor" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                {users.map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>

          {/* Timestamped Timeline Comments */}
      <div className="border rounded-xl p-3 bg-background/50 space-y-2">
        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Revision & Proofing Timeline</span>
        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {comments.length > 0 ? ( comments.map((cm, idx) => (
              <div key={cm.id || idx} className="p-2 rounded bg-card text-xs border border-border/60 space-y-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  {typeof cm.timestampSec === "number" ? ( <button type="button" onClick={() => seek(cm.timestampSec as number)}
                      className="font-mono text-primary font-bold hover:underline"
                    >
                      ⏱️ @{formatClock(cm.timestampSec)}
                    </button>
                  ) : (
                    <span>Comment</span>
                  )}
                  <span>{cm.createdAt ? new Date(cm.createdAt).toLocaleDateString() : ""}</span>
                </div>
                <p className="text-foreground whitespace-pre-wrap">{cm.comment || cm.text}</p>
              </div>
            ))
          ) : (
            <p className="text-xs text-muted-foreground text-center py-2">No timeline notes yet.</p>
          )}
        </div>
      </div>
        </>
      )}
    </aside>
  );
}
