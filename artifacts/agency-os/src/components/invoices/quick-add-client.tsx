import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListClientsQueryKey, type Client } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { isValidPhone, PHONE_ERROR } from "@/lib/phone";

const EMPTY_CLIENT = { companyName: "", gstin: "", billingAddress: "", city: "", state: "", postalCode: "", phone: "", email: "", panNumber: "" };

/** Inline "Add New Client" panel of the invoice builder: saves the client to the directory and hands it back. */
export function QuickAddClient({ onCreated, onClose }: { onCreated: (client: Client) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [newClient, setNewClient] = useState(EMPTY_CLIENT);
  const [creating, setCreating] = useState(false);

  const save = async () => {
    if (creating) return;
    if (!isValidPhone(newClient.phone)) {
      toast.error(PHONE_ERROR);
      return;
    }
    setCreating(true);
    try {
      const created = await apiJson<Client>("/api/clients", {
        method: "POST",
        body: { ...newClient, companyName: newClient.companyName.trim(), status: "ACTIVE", category: "ONE_TIME" },
      });
      await qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      setNewClient(EMPTY_CLIENT);
      onCreated(created);
      toast.success(`Client "${created.companyName}" saved & auto-filled!`);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to create client"));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="p-3.5 rounded-lg border border-primary/30 bg-primary/5 space-y-2.5 my-2">
      <div className="text-xs font-semibold text-primary">Quick Add Client (Auto-fills & Saves to Directory)</div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <Input aria-label="Company / Client Name *"
          placeholder="Company / Client Name *"
          value={newClient.companyName}
          onChange={(e) => setNewClient((p) => ({ ...p, companyName: e.target.value }))}
          className="text-xs h-8"
        />
        <Input aria-label="Client GSTIN (if registered)"
          placeholder="Client GSTIN (if registered)"
          value={newClient.gstin}
          onChange={(e) => setNewClient((p) => ({ ...p, gstin: e.target.value }))}
          className="text-xs h-8 font-mono"
        />
        <Input aria-label="Billing Address"
          placeholder="Billing Address"
          value={newClient.billingAddress}
          onChange={(e) => setNewClient((p) => ({ ...p, billingAddress: e.target.value }))}
          className="text-xs h-8 sm:col-span-2"
        />
        <Input aria-label="City"
          placeholder="City"
          value={newClient.city}
          onChange={(e) => setNewClient((p) => ({ ...p, city: e.target.value }))}
          className="text-xs h-8"
        />
        <Input aria-label="State (as on GST registration)"
          placeholder="State (as on GST registration)"
          value={newClient.state}
          onChange={(e) => setNewClient((p) => ({ ...p, state: e.target.value }))}
          className="text-xs h-8"
        />
        <Input aria-label="PIN Code"
          placeholder="PIN Code"
          value={newClient.postalCode}
          onChange={(e) => setNewClient((p) => ({ ...p, postalCode: e.target.value }))}
          className="text-xs h-8"
        />
        <Input aria-label="Phone"
          placeholder="Phone"
          value={newClient.phone}
          onChange={(e) => setNewClient((p) => ({ ...p, phone: e.target.value }))}
          aria-invalid={!isValidPhone(newClient.phone)}
          className="text-xs h-8"
        />
        <Input aria-label="Email"
          placeholder="Email"
          value={newClient.email}
          onChange={(e) => setNewClient((p) => ({ ...p, email: e.target.value }))}
          className="text-xs h-8"
        />
        <Input aria-label="PAN (Optional)"
          placeholder="PAN (Optional)"
          value={newClient.panNumber}
          onChange={(e) => setNewClient((p) => ({ ...p, panNumber: e.target.value }))}
          className="text-xs h-8 font-mono"
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" size="sm" className="h-7 text-xs" disabled={creating || !newClient.companyName.trim()} onClick={save}>
          {creating ? "Saving…" : "Save & Select Client"}
        </Button>
      </div>
    </div>
  );
}
