import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Lead } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Trash2, Edit2, Calendar, Phone, IndianRupee, Rocket } from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { useConfirm } from "@/components/common/confirm-dialog";
import { callBucket, isUnconvertedWin } from "./lead-logic";

/** A lead card on the kanban board (also used, without drag behaviour, inside the DragOverlay). */
export function SortableLeadCard({
  lead, onDelete, isDragOverlay, onEdit, onConvert,
}: {
  lead: Lead;
  onDelete?: (lead: Lead) => void;
  isDragOverlay?: boolean;
  onEdit?: (lead: Lead) => void;
  onConvert?: (lead: Lead) => void;
}) {
  const confirmAction = useConfirm();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: lead.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  const bucket = callBucket(lead.nextCallDate);
  const callIsToday = bucket === "TODAY";
  const callIsOverdue = bucket === "OVERDUE";

  return (
    <div
      ref={isDragOverlay ? undefined : setNodeRef}
      style={isDragOverlay ? undefined : style}
      {...(isDragOverlay ? {} : attributes)}
      {...(isDragOverlay ? {} : listeners)}
      className={cn(
        "bg-card border border-border rounded-lg p-3 shadow-sm group select-none",
        isDragOverlay ? "cursor-pointer shadow-lg opacity-90" : "cursor-pointer hover:shadow-md transition-all",
        isDragging && "ring-1 ring-primary/20",
      )}
    >
      <div className="flex items-start justify-between gap-1">
        <p className="text-sm font-semibold line-clamp-2 flex-1 leading-snug">{lead.title}</p>
        {!isDragOverlay && (
          <div className="flex gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 transition-opacity">
            <Button
              size="icon" variant="ghost"
              className="h-5 w-5 text-muted-foreground hover:text-foreground"
              aria-label={`Edit ${lead.title}`}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onEdit?.(lead); }}
            >
              <Edit2 className="h-3 w-3" />
            </Button>
            <Button
              size="icon" variant="ghost"
              className="h-5 w-5 text-destructive hover:text-destructive"
              aria-label={`Delete ${lead.title}`}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onClick={async (e) => {
                e.stopPropagation();
                if (await confirmAction({ title: `Delete lead "${lead.title}"?`, description: "This deletes the lead.", confirmLabel: "Delete" })) {
                  onDelete?.(lead);
                }
              }}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>

      {lead.companyName && <p className="text-xs text-muted-foreground mt-0.5">{lead.companyName}</p>}
      {lead.contactName && <p className="text-xs text-muted-foreground">{lead.contactName}</p>}

      {(lead.value ?? 0) > 0 && (
        <div className="flex items-center gap-1 mt-1.5 text-xs text-primary font-medium">
          <IndianRupee className="h-3 w-3" />
          {(lead.value ?? 0).toLocaleString("en-IN")}
        </div>
      )}

      {lead.expectedCloseDate && (
        <div className="flex items-center gap-1 mt-1 text-xs text-muted-foreground">
          <Calendar className="h-3 w-3" />
          <span>Close: {formatDateOnly(lead.expectedCloseDate)}</span>
        </div>
      )}

      {bucket && (
        <div className={cn(
          "flex items-center gap-1 mt-1 text-xs font-medium rounded px-1 py-0.5",
          callIsOverdue ? "text-red-700 bg-red-50 dark:bg-red-500/15 dark:text-red-300" : callIsToday ? "text-amber-800 bg-amber-50 dark:bg-amber-500/15 dark:text-amber-300" : "text-info bg-info/10 dark:bg-info/15",
        )}>
          <Phone className="h-3 w-3" />
          <span>Call: {formatDateOnly(lead.nextCallDate)}</span>
          {callIsToday && <span className="ml-0.5 font-bold">• Today!</span>}
          {callIsOverdue && <span className="ml-0.5 font-bold">• Overdue</span>}
        </div>
      )}

      {lead.daysInStage != null && lead.daysInStage > 0 && (
        <p className="text-xs text-muted-foreground mt-1">{lead.daysInStage}d in stage</p>
      )}

      {lead.description && (
        <p className="text-xs text-muted-foreground mt-1.5 line-clamp-2 bg-muted/30 p-1.5 rounded border border-border/40 font-mono whitespace-pre-wrap">
          {lead.description}
        </p>
      )}

      {onConvert && !isDragOverlay && isUnconvertedWin(lead) && (
        <Button
          type="button" size="sm"
          className="w-full h-7 mt-2 gap-1 text-xs bg-emerald-700 hover:bg-emerald-800 text-white"
          aria-label={`Convert ${lead.title} to client`}
          // The whole card is the drag handle: keep presses and Enter/Space on the button from lifting it.
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onConvert(lead); }}
        >
          <Rocket className="h-3 w-3" /> Convert to client
        </Button>
      )}
    </div>
  );
}
