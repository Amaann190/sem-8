import { useState } from "react";
import { createPortal } from "react-dom";
import {
  useCreateLead, useUpdateLead, useDeleteLead,
  useGetPipelineSummary, getListLeadsQueryKey, getListScheduledCallsQueryKey, getGetPipelineSummaryQueryKey,
} from "@workspace/api-client-react";
import type { Lead } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SearchBar } from "@/components/common/SearchBar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Plus, TrendingUp, ListTodo } from "lucide-react";
import { cn } from "@/lib/utils";
import { serverMessage } from "@/lib/server-error";
import { formatINR } from "@/lib/money";
import {
  DndContext, DragOverlay, closestCorners, MouseSensor, TouchSensor, KeyboardSensor, useSensor, useSensors,
  type DragStartEvent, type DragEndEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { STAGES, isStageKey } from "@/components/sales/sales-config";
import { SortableLeadCard } from "@/components/sales/lead-card";
import { DroppableStage } from "@/components/sales/stage-column";
import { SalesTasksTab } from "@/components/sales/sales-tasks-tab";
import { LeadFormDialog } from "@/components/sales/lead-form-dialog";
import { ConvertLeadDialog } from "@/components/sales/convert-lead-dialog";
import { leadFormToPayload, shouldOfferConversion, type LeadFormValues } from "@/components/sales/lead-logic";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { usePagedList, type ListPage } from "@/hooks/use-paged-list";

export default function SalesPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"funnel" | "tasks">("funnel");
  const [formOpen, setFormOpen] = useState(false);
  const [editLead, setEditLead] = useState<Lead | null>(null);
  const [activeLead, setActiveLead] = useState<Lead | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [convertLead, setConvertLead] = useState<Lead | null>(null);

  // Mouse drags after 8 px, touch drags after a short press (so the board still scrolls with a swipe on a phone),
  // and the keyboard can lift a card with Space/Enter and move it with the arrow keys (5.7-3).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // A kanban board cannot be paged: every lead is loaded (200 per request) and each column shows its first 50 cards.
  const { items: leads, isLoading, isError: leadsError, error: leadsErr, refetch: refetchLeads } = usePagedList<Lead>("/api/leads", { all: true });
  const { data: pipelineData } = useGetPipelineSummary();
  const pipeline = Array.isArray(pipelineData) ? pipelineData : [];

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: getListLeadsQueryKey() });
    qc.invalidateQueries({ queryKey: getListScheduledCallsQueryKey() });
    qc.invalidateQueries({ queryKey: getGetPipelineSummaryQueryKey() });
  };

  const createMutation = useCreateLead({
    mutation: {
      onSuccess: () => {
        toast.success("Lead created");
        refreshAll();
        setFormOpen(false);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to create lead")),
    },
  });

  const updateMutation = useUpdateLead({
    mutation: {
      onSuccess: () => {
        refreshAll();
        setFormOpen(false);
        setEditLead(null);
        toast.success("Lead updated");
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to update lead")),
    },
  });

  const stageMutation = useUpdateLead({
    mutation: {
      onSuccess: () => refreshAll(),
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to move lead"));
        // Undo the optimistic move by re-reading the server's state.
        qc.invalidateQueries({ queryKey: getListLeadsQueryKey() });
      },
    },
  });

  const deleteMutation = useDeleteLead({
    mutation: {
      onSuccess: () => {
        toast.success("Lead deleted");
        refreshAll();
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to delete lead")),
    },
  });

  const openCreate = () => {
    setEditLead(null);
    setFormOpen(true);
  };
  const openEdit = (lead: Lead) => {
    setEditLead(lead);
    setFormOpen(true);
  };

  const handleFormSubmit = (values: LeadFormValues, leadId: string | null) => {
    if (createMutation.isPending || updateMutation.isPending) return;
    // Saving a lead as Won asks for the conversion details, exactly like dragging it to Won.
    const previousStage = leadId ? editLead?.stage : null;
    const onSuccess = (saved: Lead) => {
      if (shouldOfferConversion(previousStage, saved)) setConvertLead(saved);
    };
    if (leadId) {
      // An unchanged stage is not sent: the server would restart the "days in stage" clock for it.
      const { stage, ...rest } = leadFormToPayload(values, "edit");
      updateMutation.mutate({ id: leadId, data: { ...rest, ...(stage === previousStage ? {} : { stage }) } as ReturnType<typeof leadFormToPayload> }, { onSuccess });
    } else {
      createMutation.mutate({ data: leadFormToPayload(values, "create") }, { onSuccess });
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveLead(leads.find((l) => l.id === event.active.id) ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveLead(null);
    if (!over) return;
    const leadId = String(active.id);
    // Cards are drop targets too: landing on one means the column it sits in.
    const newStage = leads.find((l) => l.id === over.id)?.stage ?? String(over.id);
    const lead = leads.find((l) => l.id === leadId);
    if (!lead || lead.stage === newStage || !isStageKey(newStage)) return;
    if (lead.stage === "WON" && lead.convertedClientId) {
      toast.error("This lead is already a client, so it stays in Won.");
      return;
    }
    // A lead that already has its client is only moved back; converting it again would be refused.
    if (newStage === "WON" && !lead.convertedClientId) {
      setConvertLead(lead);
      return;
    }
    qc.setQueriesData<ListPage<Lead>>({ queryKey: getListLeadsQueryKey() }, (old) =>
      old && Array.isArray(old.items) ? { ...old, items: old.items.map((l) => (l.id === leadId ? { ...l, stage: newStage } : l)) } : old,
    );
    stageMutation.mutate({ id: leadId, data: { stage: newStage } });
  };

  // Won and lost deals are not open pipeline.
  const pipelineTotal = pipeline.reduce((sum, s) => (s?.stage === "WON" || s?.stage === "LOST" ? sum : sum + (s?.totalValue ?? 0)), 0);

  const q = searchQuery.trim().toLowerCase();
  const filteredLeads = q
    ? leads.filter((l) =>
        [l.title, l.companyName, l.email, l.phone, l.stage, l.description, l.contactName]
          .some((field) => field?.toLowerCase().includes(q)),
      )
    : leads;

  return (
    <div className="p-6 animated-fade-in space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold font-heading">Sales Funnel</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {filteredLeads.length} leads &nbsp;·&nbsp; Open pipeline: {formatINR(pipelineTotal, { decimals: 0 })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <SearchBar placeholder="Search leads…" value={searchQuery} onChange={setSearchQuery} />
          <Button onClick={openCreate} className="gap-2 btn-micro-anim" data-testid="add-lead-btn">
            <Plus className="h-4 w-4" /> Add Lead
          </Button>
        </div>
      </div>

      {/* Tab switcher */}
      <div className="flex gap-1 p-1 bg-muted rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setTab("funnel")}
          className={cn(
            "px-4 py-1.5 rounded-md text-sm font-medium transition-all flex items-center gap-1.5",
            tab === "funnel" ? "bg-card shadow text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <TrendingUp className="h-3.5 w-3.5" /> Funnel
        </button>
        <button
          type="button"
          onClick={() => setTab("tasks")}
          className={cn(
            "px-4 py-1.5 rounded-md text-sm font-medium transition-all flex items-center gap-1.5",
            tab === "tasks" ? "bg-card shadow text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <ListTodo className="h-3.5 w-3.5" /> Sales Tasks
        </button>
      </div>

      {tab === "tasks" ? (
        <SalesTasksTab onEdit={openEdit} />
      ) : (
        <>
          {/* Pipeline summary */}
          {pipeline.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1 shrink-0 scrollbar-none">
              {STAGES.map((stage) => {
                const s = pipeline.find((p) => p?.stage === stage.key);
                const stageColor = stage.color.replace("border-t-", "border-l-");
                return (
                  <div key={stage.key} className={cn(
                    "flex-1 min-w-[110px] rounded-xl border border-l-[3px] bg-card px-3 py-3 shrink-0 shadow-xs scale-hover",
                    stageColor,
                  )}>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{stage.label}</p>
                    <p className="text-xl font-bold font-heading mt-1">{s?.count ?? 0}</p>
                    {(s?.totalValue ?? 0) > 0 && (
                      <p className="text-xs text-primary font-medium mt-0.5">{formatINR(s?.totalValue ?? 0, { decimals: 0 })}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Kanban board */}
          {leadsError && leads.length === 0 ? (
            <LoadErrorState title="Could not load the pipeline" error={leadsErr} onRetry={() => void refetchLeads()} />
          ) : isLoading ? (
            <div className="flex gap-4 overflow-x-auto pb-2 flex-1">
              {STAGES.map((s) => (
                <div key={s.key} className="min-w-[220px] rounded-xl border border-border bg-muted/30 p-3">
                  <Skeleton className="h-5 w-20 mb-3" />
                  <Skeleton className="h-24 mb-2" />
                  <Skeleton className="h-24" />
                </div>
              ))}
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCorners}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
            >
              <div className="flex gap-3 overflow-x-auto pb-4 flex-1">
                {STAGES.map((stage) => (
                  <DroppableStage
                    key={stage.key}
                    stage={stage}
                    stageLeads={filteredLeads.filter((l) => l.stage === stage.key)}
                    onDelete={(lead) => { if (!deleteMutation.isPending) deleteMutation.mutate({ id: lead.id }); }}
                    onEdit={openEdit}
                    onConvert={setConvertLead}
                  />
                ))}
              </div>
              {/* On document.body: the page's fade-in leaves a transform behind, which would shift this fixed overlay
                  (and with it the drop position) by the width of the sidebar. */}
              {createPortal(
                <DragOverlay>{activeLead ? <SortableLeadCard lead={activeLead} isDragOverlay /> : null}</DragOverlay>,
                document.body,
              )}
            </DndContext>
          )}
        </>
      )}

      <LeadFormDialog
        open={formOpen}
        onOpenChange={(open) => { setFormOpen(open); if (!open) setEditLead(null); }}
        lead={editLead}
        saving={createMutation.isPending || updateMutation.isPending}
        onSubmit={handleFormSubmit}
      />

      <ConvertLeadDialog lead={convertLead} onClose={() => setConvertLead(null)} />
    </div>
  );
}
