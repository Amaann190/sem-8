import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { CheckCircle2, UserCheck } from "lucide-react";
import type { PostDraft } from "../content-constants";
import type { DraftSetField, UserOption } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  users: UserOption[] | undefined;
}

export function AssignmentSection({ draft, setField, canManage, users }: Props) {
  return (
  <div className="bg-card border border-border rounded-xl p-4 space-y-3">
    <div className="flex items-center justify-between">
      <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
        <UserCheck className="h-3.5 w-3.5 text-primary" /> Task Assignment & Ownership
      </h3>
      {draft.assigneeId && draft.assigneeId !== "none" && (
        <Badge variant="outline" className="bg-primary/10 text-primary border-primary/20 text-xs font-semibold gap-1">
          <CheckCircle2 className="h-3 w-3" /> Auto-syncs with Task Board
        </Badge>
      )}
    </div>

    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-semibold">Assign Task Directly To</Label>
        {!canManage && (
          <span className="text-xs text-muted-foreground italic font-medium">Manager only</span>
        )}
      </div>
      <Select
        disabled={!canManage}
        value={draft.assigneeId || "__none__"}
        onValueChange={(val: string) => setField("assigneeId", val === "__none__" ? "" : val)}
      >
        <SelectTrigger aria-label="Assign Task Directly To" className={cn("text-xs", !canManage && "opacity-75 cursor-not-allowed bg-muted/50")}>
          <SelectValue placeholder="Select team member to assign…" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">-- Unassigned --</SelectItem>
          {(users ?? []).map((u) => (
            <SelectItem key={u.id} value={u.id}>
              {u.name} ({u.systemRole || u.role || "Team"})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!canManage ? (
        <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">
          Only managers and administrators can assign or unassign team members.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Assigning an employee automatically creates and updates a linked task on their Task Board with deadlines synced directly from this post.
        </p>
      )}
    </div>

    <div className="space-y-1.5 pt-2 border-t border-border/60">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-semibold">Publisher / Upload Authority (Who Posts Live)</Label>
      </div>
      <Select
        disabled={!canManage}
        value={draft.publisherId || "__none__"}
        onValueChange={(val: string) => setField("publisherId", val === "__none__" ? "" : val)}
      >
        <SelectTrigger aria-label="Publisher / Upload Authority (Who Posts Live)" className={cn("text-xs", !canManage && "opacity-75 cursor-not-allowed bg-muted/50")}>
          <SelectValue placeholder="Select who will upload & post live…" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">-- No Publisher Assigned --</SelectItem>
          {(users ?? []).map((u) => (
            <SelectItem key={u.id} value={u.id}>
              {u.name} ({u.systemRole || u.role || "Team"})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  </div>
  );
}
