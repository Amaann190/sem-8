import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Calendar } from "lucide-react";
import { addDaysToDateString } from "@/lib/ist";
import { getTodayDateString, type PanelState, type PostDraft } from "../content-constants";
import type { DraftSetField } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  mode: PanelState["mode"];
}

export function SchedulingSection({ draft, setField, canManage, mode }: Props) {
  return (
  <div className="bg-card border border-border rounded-xl p-4 space-y-4">
    <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
      <Calendar className="h-3.5 w-3.5 text-primary" /> Scheduling & Timelines
    </h3>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Post Date</Label>
        <Input aria-label="Post Date"
          type="date"
          disabled={!canManage}
          className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}
          min={getTodayDateString()}
          value={draft.scheduledAt?.slice(0, 10) ?? ""}
          onChange={(e) => {
            const nextPostDate = e.target.value;
            setField("scheduledAt", nextPostDate);
            if (mode === "create" && !draft.taskDueDate && nextPostDate) {
              // Calendar arithmetic on the date string (no Date/UTC round trip, which shifted the day in IST).
              const todayStr = getTodayDateString();
              const suggested = addDaysToDateString(nextPostDate, -3);
              setField("taskDueDate", suggested < todayStr ? todayStr : suggested);
            }
          }}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <Label className="text-xs font-semibold">Task Due Date</Label>
          {canManage && draft.scheduledAt && (
            <button
              type="button"
              className="text-xs text-primary hover:underline font-medium"
              onClick={() => {
                const scheduled = draft.scheduledAt.slice(0, 10);
                if (/^\d{4}-\d{2}-\d{2}$/.test(scheduled)) {
                  setField("taskDueDate", addDaysToDateString(scheduled, -3));
                }
              }}
            >
              -3 days
            </button>
          )}
        </div>
        <Input aria-label="Scheduled date"
          type="date"
          disabled={!canManage}
          className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}
          value={draft.taskDueDate?.slice(0, 10) ?? ""}
          onChange={(e) => setField("taskDueDate", e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Shoot Date</Label>
        <Input aria-label="Shoot Date"
          type="date"
          disabled={!canManage}
          className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}
          min={getTodayDateString()}
          value={draft.shootDate?.slice(0, 10) ?? ""}
          onChange={(e) => setField("shootDate", e.target.value)}
        />
      </div>
    </div>
  </div>
  );
}
