import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Layers, Plus, RefreshCw } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import type { ProjectOption, SubprojectItem } from "../task-types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectOption | null;
  /** Called with the new subproject so the caller can select it. */
  onCreated: (created: SubprojectItem) => void;
}

/** Create a subproject under the chosen project without leaving the task dialog. */
export function QuickAddSubprojectDialog({ open, onOpenChange, project, onCreated }: Props) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setName("");
  }, [open]);

  const submit = async () => {
    if (busy) return;
    if (!project || !name.trim()) {
      toast.error("Please enter a subproject name");
      return;
    }
    setBusy(true);
    try {
      const created = await apiJson<SubprojectItem>(`/api/projects/${project.id}/subprojects`, {
        method: "POST",
        body: { name: name.trim(), status: "IN_PROGRESS", priority: "MEDIUM" },
      });
      // Show it in the picker straight away; the invalidation then refreshes the real list.
      qc.setQueryData<SubprojectItem[]>(["task-subprojects", project.id], (old) => [...(old ?? []), created]);
      void qc.invalidateQueries({ queryKey: ["task-subprojects", project.id] });
      onCreated(created);
      toast.success(`Subproject "${created.name}" created and assigned!`);
      setName("");
      onOpenChange(false);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to create subproject"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            Quick Add Subproject
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <p className="text-xs text-muted-foreground">
            Add a new module/subproject under <strong>{project?.name || "the project"}</strong>.
          </p>
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold">Subproject Name *</Label>
            <Input aria-label="Subproject Name"
              placeholder="e.g. Video Editing, Color Grading, Sprint 1"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={submit} disabled={busy || !name.trim()}>
            {busy ? <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1.5" />}
            Create & Select
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
