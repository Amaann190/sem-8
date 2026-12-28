import { useState } from "react";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { useListLeads, useUpdateLead, getListLeadsQueryKey } from "@workspace/api-client-react";
import type { Lead, LeadInput } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/App";
import { toast } from "sonner";
import { serverMessage } from "@/lib/server-error";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SearchBar } from "@/components/common/SearchBar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TrendingUp, Calendar, Phone, Mail, FileText, ArrowRight, Rocket } from "lucide-react";
import { cn, formatDateOnly } from "@/lib/utils";
import { ConvertLeadDialog } from "@/components/sales/convert-lead-dialog";
import { isUnconvertedWin, shouldOfferConversion } from "@/components/sales/lead-logic";

type LeadRow = Lead & { description?: string | null; notes?: string | null; nextCallDate?: string | null };

const STAGES = [
  { key: "LEAD", label: "Lead", color: "border-t-slate-400" },
  { key: "CONTACTED", label: "Contacted", color: "border-t-blue-400" },
  { key: "DEMO_GIVEN", label: "Demo Given", color: "border-t-indigo-400" },
  { key: "PROPOSAL_SENT", label: "Proposal Sent", color: "border-t-violet-400" },
  { key: "NEGOTIATION", label: "Negotiation", color: "border-t-amber-400" },
  { key: "WON", label: "Won", color: "border-t-emerald-500" },
  { key: "LOST", label: "Lost", color: "border-t-rose-400" },
];

export default function EmployeeLeadsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedLead, setSelectedLead] = useState<LeadRow | null>(null);
  const [convertLead, setConvertLead] = useState<Lead | null>(null);

  // Form states for lead update
  const [stage, setStage] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");

  const { data: leads, isLoading, isError, error: loadError, refetch } = useListLeads();

  // The API already scopes this response to the current employee. Never use
  // an unscoped fallback here, otherwise an empty result would reveal the
  // entire sales pipeline.
  // useListLeads takes no search parameter, so the search box filters the (already scoped) list here.
  const searchTerm = search.trim().toLowerCase();
  const displayLeads = ((leads ?? []) as LeadRow[]).filter(
    (l) =>
      !searchTerm ||
      [l.title, l.companyName, l.contactName, l.email].some((v) => (v ?? "").toLowerCase().includes(searchTerm)),
  );

  const updateLeadMutation = useUpdateLead({
    mutation: {
      onSuccess: () => {
        toast.success("Lead updated successfully");
        qc.invalidateQueries({ queryKey: getListLeadsQueryKey() });
        setSelectedLead(null);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to update lead")),
    },
  });

  const openEditModal = (lead: LeadRow) => {
    setSelectedLead(lead);
    setStage(lead.stage || "LEAD");
    setFollowUpDate(lead.nextCallDate ? lead.nextCallDate.split("T")[0] : "");
    setDescription(lead.description || "");
    setNotes(lead.notes || "");
  };

  const handleSave = () => {
    if (!selectedLead) return;
    const data: LeadInput & { nextCallDate: string | null; description: string; notes: string } = {
      title: selectedLead.title,
      // An unchanged stage is not sent: the server would restart the "days in stage" clock for it.
      ...(stage === selectedLead.stage ? {} : { stage }),
      nextCallDate: followUpDate || null,
      description,
      notes,
    };
    const previousStage = selectedLead.stage;
    updateLeadMutation.mutate({ id: selectedLead.id, data }, {
      onSuccess: (saved) => {
        if (shouldOfferConversion(previousStage, saved)) setConvertLead(saved);
      },
    });
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 animated-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
        <div>
          <h1 className="text-2xl font-bold font-heading tracking-tight flex items-center gap-2">
            <TrendingUp className="h-6 w-6 text-primary" /> Sales Leads
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Manage stages, follow-up timelines, and discussion notes for your sales leads
          </p>
        </div>
        <div className="w-full sm:w-72">
          <SearchBar
            placeholder="Search leads…"
            value={search}
            onChange={setSearch}
          />
        </div>
      </div>

      {/* Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Card key={i}><CardContent className="p-5"><Skeleton className="h-28" /></CardContent></Card>
          ))}
        </div>
      ) : isError ? (
        <LoadErrorState title="Could not load leads" error={loadError} onRetry={() => refetch()} />
      ) : displayLeads.length === 0 ? (
        <div className="text-center py-16 bg-card border border-border rounded-2xl p-8">
          <div className="inline-flex p-4 rounded-2xl bg-muted/60 mb-4">
            <TrendingUp className="h-10 w-10 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-semibold text-foreground">No leads found</h3>
          <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
            There are no sales leads to show yet.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {displayLeads.map((l) => {
            const stageConfig = STAGES.find(s => s.key === l.stage) || STAGES[0];
            return (
              <Card
                key={l.id}
                className="scale-hover border border-border/80 hover:border-primary/50 transition-all cursor-pointer group"
                onClick={() => openEditModal(l)}
              >
                <CardContent className="p-5 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-bold text-foreground text-sm group-hover:text-primary transition-colors line-clamp-1">
                        {l.title || l.contactName}
                      </h3>
                      {l.companyName && (
                        <p className="text-xs text-muted-foreground font-medium truncate mt-0.5">{l.companyName}</p>
                      )}
                    </div>
                    <Badge variant="outline" className="text-xs uppercase font-semibold shrink-0">
                      {stageConfig.label}
                    </Badge>
                  </div>

                  <div className="space-y-1.5 text-xs text-muted-foreground pt-2 border-t border-border/40">
                    {l.email && (
                      <div className="flex items-center gap-2 truncate">
                        <Mail className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{l.email}</span>
                      </div>
                    )}
                    {l.phone && (
                      <div className="flex items-center gap-2 truncate">
                        <Phone className="h-3.5 w-3.5 shrink-0" />
                        <span>{l.phone}</span>
                      </div>
                    )}
                    {l.nextCallDate && (
                      <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-medium">
                        <Calendar className="h-3.5 w-3.5 shrink-0" />
                        <span>Follow-up: {formatDateOnly(l.nextCallDate)}</span>
                      </div>
                    )}
                    {l.description && (
                      <div className="mt-2 text-xs bg-muted/40 p-2 rounded-lg border border-border/50 text-foreground/90 whitespace-pre-wrap line-clamp-3 font-mono text-xs">
                        {l.description}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-xs pt-1 text-muted-foreground">
                    <span className="font-semibold text-primary">{l.value ? `₹${l.value.toLocaleString()}` : "Value N/A"}</span>
                    <span className="flex items-center gap-1 text-primary font-medium group-hover:underline">
                      Update Lead <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>

                  {isUnconvertedWin(l) && (
                    <Button
                      type="button" size="sm"
                      className="w-full h-8 gap-1.5 text-xs bg-emerald-700 hover:bg-emerald-800 text-white"
                      aria-label={`Convert ${l.title} to client`}
                      onClick={(e) => { e.stopPropagation(); setConvertLead(l); }}
                    >
                      <Rocket className="h-3.5 w-3.5" /> Convert to client
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ConvertLeadDialog lead={convertLead} onClose={() => setConvertLead(null)} />

      {/* Edit Lead Modal for Employee */}
      <Dialog open={!!selectedLead} onOpenChange={(open) => !open && setSelectedLead(null)}>
        <DialogContent className="max-w-lg">
          {selectedLead && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-xl font-heading">
                  <TrendingUp className="h-5 w-5 text-primary" /> Update Lead Progress
                </DialogTitle>
              </DialogHeader>

              <div className="space-y-4 pt-2">
                <div>
                  <Label className="text-xs font-semibold">Lead Stage</Label>
                  <Select value={stage} onValueChange={setStage} disabled={!!selectedLead.convertedClientId && selectedLead.stage === "WON"}>
                    <SelectTrigger aria-label="Lead Stage" className="mt-1 text-xs">
                      <SelectValue placeholder="Select stage" />
                    </SelectTrigger>
                    <SelectContent>
                      {STAGES.map((s) => (
                        <SelectItem key={s.key} value={s.key} className="text-xs">
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label className="text-xs font-semibold">Next Follow-Up Date</Label>
                  <Input aria-label="Next Follow-Up Date"
                    type="date"
                    value={followUpDate}
                    onChange={(e) => setFollowUpDate(e.target.value)}
                    className="mt-1 text-xs"
                  />
                </div>

                <div>
                  <Label className="text-xs font-semibold">Lead Description / Research Notes</Label>
                  <Textarea aria-label="Lead Description / Research Notes"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={6}
                    placeholder={`• Company Location: Mumbai, Maharashtra
• Industry: Digital Marketing
• Website: www.company.com
• Contacted through LinkedIn
• Looking for Website + Social Media Management
• Existing Marketing Agency contract ends next month
• Budget approximately ₹80,000/month
• Decision maker: Marketing Manager
• Best time to call: 3 PM – 5 PM
• Follow-up after proposal submission
• Competitors: XYZ Agency
• Additional observations...`}
                    className="mt-1 text-xs resize-y w-full whitespace-pre-wrap font-mono sm:font-sans bg-background"
                  />
                </div>

                <div>
                  <Label className="text-xs font-semibold">Activity Notes</Label>
                  <Textarea aria-label="Activity Notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={4}
                    placeholder="Log recent conversation details or client feedback..."
                    className="mt-1 text-xs"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-border">
                  <Button variant="ghost" size="sm" onClick={() => setSelectedLead(null)}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={handleSave} disabled={updateLeadMutation.isPending}>
                    Save Changes
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
