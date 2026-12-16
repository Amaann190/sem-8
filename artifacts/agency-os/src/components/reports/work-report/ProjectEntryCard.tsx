import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectEntry, SystemProject } from "../report-types";

const ENTRY_STATUSES = ["In Progress", "Completed", "On Hold", "Delayed"] as const;

/** The stored project id when there is one, else a system project whose name matches the typed name. */
function selectedProjectValue(entry: ProjectEntry, systemProjects: SystemProject[]): string {
  if (entry.projectId && entry.projectId !== "none") return String(entry.projectId);
  const byName = systemProjects.find((sys) => sys.name?.toLowerCase() === entry.projectName?.toLowerCase());
  return byName?.id ? String(byName.id) : "none";
}

export function ProjectEntryCard({
  entry,
  index,
  disabled,
  systemProjects,
  onUpdate,
  onRemove,
}: {
  entry: ProjectEntry;
  index: number;
  /** True when the viewer cannot edit this report. */
  disabled: boolean;
  systemProjects: SystemProject[];
  onUpdate: (id: string, patch: Partial<ProjectEntry>) => void;
  onRemove: (id: string) => void;
}) {
  const handleProjectPick = (val: string) => {
    if (val === "none") {
      onUpdate(entry.id, { projectId: "none" });
      return;
    }
    const picked = systemProjects.find((sys) => String(sys.id) === val);
    if (picked) {
      onUpdate(entry.id, {
        projectId: String(picked.id),
        projectName: picked.name || entry.projectName,
        clientName: picked.clientName || entry.clientName || "",
      });
    }
  };

  return (
    <Card className="p-5 border border-border bg-card/60 shadow-xs w-full space-y-4 rounded-xl">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-3">
        <span className="text-sm font-bold text-foreground flex items-center gap-2">
          <span className="h-6 w-6 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs">{index + 1}</span>
          Project Entry #{index + 1}
          {entry.projectName && <span className="text-muted-foreground font-normal">• {entry.projectName}</span>}
        </span>
        {!disabled && (
          <Button size="sm" variant="ghost" onClick={() => onRemove(entry.id)} className="text-xs text-destructive hover:bg-destructive/10 hover:text-destructive h-8">
            <Trash2 className="h-4 w-4 mr-1" /> Remove
          </Button>
        )}
      </div>

      {entry.managerComment && (
        <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300 text-xs">
          💬 <strong>Manager Comment:</strong> {entry.managerComment}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Select Project</Label>
          <Select disabled={disabled} value={selectedProjectValue(entry, systemProjects)} onValueChange={handleProjectPick}>
            <SelectTrigger aria-label="Select Project" className="h-10 text-sm w-full">
              <SelectValue placeholder="Select a project..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No Project</SelectItem>
              {systemProjects
                .filter((p) => p && p.id)
                .map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Project Name</Label>
          <Input aria-label="Project Name"
            disabled={disabled}
            value={entry.projectName}
            onChange={(e) => onUpdate(entry.id, { projectName: e.target.value })}
            placeholder="e.g. Website Redesign & SEO Campaign"
            className="h-10 text-sm w-full"
          />
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Client Name</Label>
          <Input aria-label="Client Name"
            disabled={disabled}
            value={entry.clientName}
            onChange={(e) => onUpdate(entry.id, { clientName: e.target.value })}
            placeholder="e.g. Acme Corp"
            className="h-10 text-sm w-full"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Tasks Executed / Accomplishments</Label>
        <Textarea aria-label="Tasks Executed / Accomplishments"
          disabled={disabled}
          value={entry.taskDescription}
          onChange={(e) => onUpdate(entry.id, { taskDescription: e.target.value })}
          placeholder="Detail specific tasks executed, key deliverables finished, milestones met, or active items..."
          className="text-sm min-h-[90px] w-full leading-relaxed"
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Completion %</Label>
          <Input aria-label="Completion %"
            type="number"
            min={0}
            max={100}
            disabled={disabled}
            value={entry.completionPercentage}
            onChange={(e) => onUpdate(entry.id, { completionPercentage: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })}
            className="h-10 text-sm w-full"
          />
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Hours Spent</Label>
          <Input aria-label="Hours Spent"
            type="number"
            min={0}
            step="any"
            disabled={disabled}
            value={entry.hoursSpent}
            onChange={(e) => onUpdate(entry.id, { hoursSpent: Math.max(0, Number(e.target.value) || 0) })}
            className="h-10 text-sm w-full"
          />
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Status</Label>
          <Select disabled={disabled} value={entry.status || "In Progress"} onValueChange={(v) => onUpdate(entry.id, { status: v })}>
            <SelectTrigger aria-label="Status" className="h-10 text-sm w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENTRY_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </Card>
  );
}
