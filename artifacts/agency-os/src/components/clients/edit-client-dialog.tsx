import { useEffect, useState } from "react";
import type { Client, ClientUpdate } from "@workspace/api-client-react";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { extractClientFields } from "@/lib/utils";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { CLIENT_CATEGORY_OPTIONS } from "./client-labels";

interface FormState {
  companyName: string;
  contactPerson: string;
  phone: string;
  email: string;
  category: string;
  health: string;
  serviceType: string;
  platforms: string;
  targetAudience: string;
  notes: string;
  websiteUrl: string;
  socialHandles: string;
}

function fromClient(client: Client): FormState {
  const parsed = extractClientFields(client);
  return {
    companyName: client.companyName || "",
    contactPerson: client.contactPerson || "",
    phone: client.phone || "",
    email: client.email || "",
    category: client.category || "RETAINER",
    health: client.health || "GREEN",
    serviceType: parsed.rawServiceType || client.serviceType || "",
    platforms: parsed.rawPlatforms || client.platforms || "",
    targetAudience: parsed.rawTargetAudience || client.targetAudience || "",
    notes: parsed.notes || "",
    websiteUrl: client.websiteUrl || "",
    socialHandles: client.socialHandles || "",
  };
}

import { isValidPhone, PHONE_ERROR } from "@/lib/phone";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Blank optional fields are sent as null so they are really cleared; `undefined` would leave the old value. */
const orNull = (v: string): string | null => (v.trim() ? v.trim() : null);

export function buildClientUpdate(f: FormState): ClientUpdate {
  return {
    companyName: f.companyName.trim(),
    contactPerson: orNull(f.contactPerson),
    phone: orNull(f.phone),
    email: orNull(f.email),
    category: f.category,
    health: f.health,
    serviceType: orNull(f.serviceType),
    platforms: orNull(f.platforms),
    targetAudience: orNull(f.targetAudience),
    notes: orNull(f.notes),
    websiteUrl: orNull(f.websiteUrl),
    socialHandles: orNull(f.socialHandles),
  };
}

/** Field-level problems, keyed by field name. Empty when the form is valid. */
export function validateClientForm(f: FormState): Partial<Record<keyof FormState, string>> {
  const errors: Partial<Record<keyof FormState, string>> = {};
  if (!f.companyName.trim()) errors.companyName = "Company name is required";
  if (f.email.trim() && !EMAIL_PATTERN.test(f.email.trim())) errors.email = "Enter a valid email address";
  if (!isValidPhone(f.phone)) errors.phone = PHONE_ERROR;
  if (f.websiteUrl.trim() && !safeHttpUrl(f.websiteUrl.trim())) errors.websiteUrl = "Enter a full address starting with http:// or https://";
  return errors;
}

export function EditClientDialog({
  open,
  onOpenChange,
  client,
  saving,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
  saving: boolean;
  onSave: (data: ClientUpdate) => void;
}) {
  const [form, setForm] = useState<FormState>(() => fromClient(client));
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});

  // Re-seed from the latest saved client every time the dialog opens.
  useEffect(() => {
    if (open) {
      setForm(fromClient(client));
      setErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  const submit = () => {
    if (saving) return;
    const found = validateClientForm(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    onSave(buildClientUpdate(form));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Pencil className="h-4 w-4 text-primary" /> Edit Client Details
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="edit-company-name">Company Name *</Label>
            <Input
              id="edit-company-name"
              value={form.companyName}
              onChange={(e) => set("companyName", e.target.value)}
              placeholder="Company name"
              aria-invalid={!!errors.companyName}
            />
            {errors.companyName && <p className="text-xs text-destructive">{errors.companyName}</p>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-contact-person">Contact Person</Label>
              <Input id="edit-contact-person" value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} placeholder="Contact name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-category">Billing Category</Label>
              <Select value={form.category} onValueChange={(v) => set("category", v ?? "RETAINER")}>
                <SelectTrigger id="edit-category"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CLIENT_CATEGORY_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-email">Email</Label>
              <Input
                id="edit-email"
                type="email"
                value={form.email}
                onChange={(e) => set("email", e.target.value)}
                placeholder="email@example.com"
                aria-invalid={!!errors.email}
              />
              {errors.email && <p className="text-xs text-destructive">{errors.email}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-phone">Phone</Label>
              <Input id="edit-phone" type="tel" inputMode="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="+91..." aria-invalid={!!errors.phone} />
              {errors.phone && <p className="text-xs text-destructive">{errors.phone}</p>}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-service">Service</Label>
              <Input id="edit-service" value={form.serviceType} onChange={(e) => set("serviceType", e.target.value)} placeholder="e.g. Social Media Management" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-platforms">Platforms</Label>
              <Input id="edit-platforms" value={form.platforms} onChange={(e) => set("platforms", e.target.value)} placeholder="e.g. Instagram, Facebook" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-target-audience">Target Audience</Label>
            <Input id="edit-target-audience" value={form.targetAudience} onChange={(e) => set("targetAudience", e.target.value)} placeholder="e.g. Gen Z, B2B Professionals" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-health">Health Status</Label>
              <Select value={form.health} onValueChange={(v) => set("health", v ?? "GREEN")}>
                <SelectTrigger id="edit-health"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="GREEN">Healthy</SelectItem>
                  <SelectItem value="YELLOW">At Risk</SelectItem>
                  <SelectItem value="RED">Critical</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-website">Website URL</Label>
              <Input
                id="edit-website"
                value={form.websiteUrl}
                onChange={(e) => set("websiteUrl", e.target.value)}
                placeholder="https://..."
                aria-invalid={!!errors.websiteUrl}
              />
              {errors.websiteUrl && <p className="text-xs text-destructive">{errors.websiteUrl}</p>}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-social">Social Handles</Label>
            <Input id="edit-social" value={form.socialHandles} onChange={(e) => set("socialHandles", e.target.value)} placeholder="@handle" />
          </div>
          <div className="space-y-1.5 pt-2 border-t border-border">
            <Label htmlFor="edit-notes" className="font-semibold text-foreground">Notes & Directives</Label>
            <Textarea
              id="edit-notes"
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="Client instructions, brand guidelines, important reminders, internal comments..."
              rows={3}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={!form.companyName.trim() || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            Save Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
