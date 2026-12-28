import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import type { Lead } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { SortableLeadCard } from "./lead-card";
import { STAGES } from "./sales-config";
import { Button } from "@/components/ui/button";
import { PAGE_SIZE } from "@/lib/paging";

export function DroppableStage({
  stage, stageLeads, onDelete, onEdit, onConvert,
}: {
  stage: (typeof STAGES)[number];
  stageLeads: Lead[];
  onDelete: (lead: Lead) => void;
  onEdit: (lead: Lead) => void;
  onConvert: (lead: Lead) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.key });
  // A board cannot be paged, so a long column shows its first 50 cards and a button for the rest.
  const [shown, setShown] = useState(PAGE_SIZE);
  const visibleLeads = stageLeads.slice(0, shown);

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "min-w-[220px] max-w-[240px] shrink-0 rounded-xl border border-border border-t-2 bg-muted/30 transition-colors flex flex-col",
        stage.color,
        isOver && "ring-2 ring-primary/30 bg-primary/5",
      )}
    >
      <div className="flex items-center justify-between px-3 py-2.5 bg-card/50 rounded-t-xl border-b border-border/50">
        <p className="text-sm font-semibold">{stage.label}</p>
        <Badge variant="secondary" className="text-xs px-1.5 py-0">{stageLeads.length}</Badge>
      </div>

      <div className="p-2 space-y-2 flex-1 min-h-[150px]">
        <SortableContext items={visibleLeads.map((l) => l.id)} strategy={verticalListSortingStrategy}>
          {visibleLeads.map((lead) => (
            <SortableLeadCard key={lead.id} lead={lead} onDelete={onDelete} onEdit={onEdit} onConvert={onConvert} />
          ))}
        </SortableContext>

        {stageLeads.length > shown && (
          <Button type="button" variant="outline" size="sm" className="w-full text-xs" onClick={() => setShown((n) => n + PAGE_SIZE)}>
            Show {Math.min(PAGE_SIZE, stageLeads.length - shown)} more ({stageLeads.length - shown} hidden)
          </Button>
        )}

        {stageLeads.length === 0 && (
          <div className="flex items-center justify-center py-6 h-full">
            <div className="flex flex-col items-center text-muted-foreground">
              <TrendingUp className="h-5 w-5 mb-1" />
              <p className="text-xs">Drop here</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
