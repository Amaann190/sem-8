import { AlertCircle, Calendar, CheckCircle2, Clock, ListTodo } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TaskCounts } from "../task-filters";

/** The five stat chips above the board. All of them count approved tasks only. */
export function AdminStatChips({ counts }: { counts: TaskCounts }) {
  const chips = [
    { label: "Approved", value: counts.approved, accent: "border-l-primary", icon: <ListTodo className="h-4 w-4" /> },
    { label: "Due Today", value: counts.dueToday, accent: "border-l-amber-500", icon: <Calendar className="h-4 w-4" /> },
    { label: "In Progress", value: counts.inProgress, accent: "border-l-blue-500", icon: <Clock className="h-4 w-4" /> },
    { label: "Completed", value: counts.done, accent: "border-l-emerald-500", icon: <CheckCircle2 className="h-4 w-4" /> },
    { label: "Overdue", value: counts.overdue, accent: counts.overdue > 0 ? "border-l-rose-500" : "border-l-slate-300", icon: <AlertCircle className="h-4 w-4" /> },
  ];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {chips.map(({ label, value, accent, icon }) => (
        <div key={label} className={cn("bg-card border border-l-[3px] rounded-xl p-4 scale-hover shadow-xs", accent)}>
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
              <p className="text-2xl font-bold font-heading mt-1">{value}</p>
            </div>
            <div className="p-2 rounded-xl bg-primary/10 text-primary shrink-0">{icon}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
