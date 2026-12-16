import { Building, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ProjectEntry, SystemProject } from "../report-types";
import { ProjectEntryCard } from "./ProjectEntryCard";

export function ProjectEntriesCard({
  projects,
  isEditable,
  systemProjects,
  isAutoFilling,
  onAutoFill,
  onAdd,
  onUpdate,
  onRemove,
}: {
  projects: ProjectEntry[];
  isEditable: boolean;
  systemProjects: SystemProject[];
  isAutoFilling: boolean;
  onAutoFill: () => void;
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<ProjectEntry>) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <Card className="border-border bg-card shadow-xs w-full">
      <CardHeader className="pb-3 border-b border-border/50 flex flex-row items-center justify-between gap-4">
        <div>
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Building className="h-4 w-4 text-primary" /> Projects & Key Deliverables
          </CardTitle>
          <CardDescription className="text-xs">Log project tasks, completion percentages, client names, and time spent.</CardDescription>
        </div>
        {isEditable && (
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              onClick={onAutoFill}
              disabled={isAutoFilling}
              className="text-xs border-primary/30 text-primary hover:bg-primary/10 gap-1.5"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isAutoFilling ? "Auto-filling..." : "Auto-Fill from Tasks"}
            </Button>
            <Button size="sm" onClick={onAdd} className="bg-primary text-primary-foreground hover:bg-primary/90 text-xs">
              <Plus className="h-4 w-4 mr-1.5" /> Add Project Entry
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="p-6">
        {projects.length === 0 ? (
          <div className="text-center py-10 border border-dashed rounded-xl text-muted-foreground text-sm space-y-2 bg-muted/20">
            <Building className="h-8 w-8 text-muted-foreground/50 mx-auto" />
            <p className="font-medium">No project entries added yet.</p>
            {isEditable && <p className="text-xs">Click &quot;Add Project Entry&quot; above to log your work deliverables.</p>}
          </div>
        ) : (
          <div className="space-y-6 w-full">
            {projects.map((entry, idx) => (
              <ProjectEntryCard
                key={entry.id}
                entry={entry}
                index={idx}
                disabled={!isEditable}
                systemProjects={systemProjects}
                onUpdate={onUpdate}
                onRemove={onRemove}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
