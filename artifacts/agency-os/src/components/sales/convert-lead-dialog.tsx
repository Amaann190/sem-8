import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useConvertLead, getListLeadsQueryKey, getListScheduledCallsQueryKey } from "@workspace/api-client-react";
import type { Lead } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Rocket, CheckCircle2 } from "lucide-react";
import { serverMessage } from "@/lib/server-error";
import { useAuth } from "@/App";
import { hasModuleAccess } from "@/lib/permissions";

const SELECT_CLASS =
  "w-full h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** One-click conversion of a won lead into a client + project + SOP tasks (+ optional first document). */
export function ConvertLeadDialog({ lead, onClose }: { lead: Lead | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const [retainer, setRetainer] = useState("");
  const [template, setTemplate] = useState("SOCIAL_MEDIA");
  const [doc, setDoc] = useState("INVOICE");

  useEffect(() => {
    if (lead) {
      setRetainer(String(lead.value && lead.value > 0 ? lead.value : 50000));
      setTemplate("SOCIAL_MEDIA");
      setDoc("INVOICE");
    }
  }, [lead]);

  const convert = useConvertLead({
    mutation: {
      onSuccess: (data) => {
        toast.success(`Converted to client "${data.client?.companyName ?? ""}" with ${data.tasksCreated ?? 0} SOP tasks`);
        qc.invalidateQueries({ queryKey: getListLeadsQueryKey() });
        qc.invalidateQueries({ queryKey: getListScheduledCallsQueryKey() });
        qc.invalidateQueries({ queryKey: ["clients"] });
        qc.invalidateQueries({ queryKey: ["projects"] });
        qc.invalidateQueries({ queryKey: ["tasks"] });
        onClose();
        // Sales staff without the Clients module cannot open the client page, so they stay where they are.
        if (data.client?.id && hasModuleAccess(user, "clients")) setLocation(`/clients/${data.client.id}`);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to convert lead")),
    },
  });

  const retainerNum = Number(retainer);
  const retainerInvalid = retainer.trim() === "" || !Number.isFinite(retainerNum) || retainerNum < 0;
  const busy = convert.isPending;

  const submit = () => {
    if (!lead || busy || retainerInvalid) return;
    convert.mutate({
      id: lead.id,
      data: { monthlyRetainer: retainerNum, projectTemplate: template, createDocument: doc },
    });
  };

  return (
    <Dialog open={!!lead} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
            <Rocket className="h-5 w-5" />
            Convert Lead to Retainer Client
          </DialogTitle>
        </DialogHeader>
        {lead && (
          <div className="space-y-4 pt-2">
            <div className="p-3 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs">
              <p className="font-semibold text-emerald-800 dark:text-emerald-300">{lead.companyName || lead.title}</p>
              <p className="text-muted-foreground mt-0.5">
                Contact: {lead.contactName || "Direct"} • {lead.email || "No email"}
              </p>
              <p className="text-emerald-700 dark:text-emerald-400 mt-1">
                1-Click Automation: Auto-creates Client profile, Project workspace, and 7-8 standard agency SOP onboarding tasks.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="convert-retainer">Monthly Retainer (₹)</Label>
                <Input
                  id="convert-retainer"
                  type="number" min={0} step="any"
                  value={retainer}
                  onChange={(e) => setRetainer(e.target.value)}
                  placeholder="50000"
                  aria-invalid={retainerInvalid}
                />
                {retainerInvalid && <p className="text-xs text-destructive">Enter an amount of 0 or more</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="convert-template">Project Template</Label>
                <select id="convert-template" className={SELECT_CLASS} value={template} onChange={(e) => setTemplate(e.target.value)}>
                  <option value="SOCIAL_MEDIA">Social Media & Content (8 Tasks)</option>
                  <option value="PERFORMANCE_ADS">Performance Ads & Funnel (7 Tasks)</option>
                  <option value="WEBSITE">Website & Tech Build (8 Tasks)</option>
                  <option value="BRANDING">Branding & Identity (7 Tasks)</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="convert-doc">Initial Finance Document</Label>
              <select id="convert-doc" className={SELECT_CLASS} value={doc} onChange={(e) => setDoc(e.target.value)}>
                <option value="INVOICE">Generate First Month Proforma Invoice (Draft)</option>
                <option value="QUOTATION">Generate Proposal Quotation</option>
                <option value="NONE">Do Not Generate Document Yet</option>
              </select>
            </div>

            <DialogFooter className="mt-6 flex justify-between gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button
                type="button"
                className="gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                disabled={busy || retainerInvalid}
                onClick={submit}
              >
                <CheckCircle2 className="h-4 w-4" />
                {busy ? "Converting..." : "Confirm & Launch Client 🚀"}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
