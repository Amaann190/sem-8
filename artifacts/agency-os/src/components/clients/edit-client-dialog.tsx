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
import { valuesChanged } from "@/lib/unsaved-changes";
import { CLIENT_CATEGORY_OPTIONS } from "./client-labels";
import { quotaKind, type QuotaKind } from "./deliverable-quotas";
import { GST_STATE_CODES, isValidGstin, isValidPan, stateCodeFromName } from "@/lib/money";

const QUOTA_FIELDS: Array<{ kind: QuotaKind; key: "reels" | "carousels" | "stories" | "statics"; label: string }> = [
  { kind: "REEL", key: "reels", label: "Reels / Shorts" },
  { kind: "CAROUSEL", key: "carousels", label: "Carousels" },
  { kind: "STORY", key: "stories", label: "Stories" },
  { kind: "STATIC", key: "statics", label: "Static Posts" },
];
const NO_STATE = "NONE";

function quotaTotal(client: Client, kind: QuotaKind): string {
  const total = (client.deliverableQuotas ?? [])
    .filter((q) => quotaKind(q.type) === kind)
    .reduce((sum, q) => sum + (Number(q.monthlyQuota) || 0), 0);
  return total > 0 ? String(total) : "";
}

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
  gstin: string;
  panNumber: string;
  billingAddress: string;
  city: string;
  state: string;
  postalCode: string;
  monthlyRetainer: string;
  reels: string;
  carousels: string;
  stories: string;
  statics: string;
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
    gstin: client.gstin || "",
    panNumber: client.panNumber || "",
    billingAddress: client.billingAddress || "",
    city: client.city || "",
    state: client.state || "",
    postalCode: client.postalCode || "",
    monthlyRetainer: client.monthlyRetainer ? String(client.monthlyRetainer) : "",
    reels: quotaTotal(client, "REEL"),
    carousels: quotaTotal(client, "CAROUSEL"),
    stories: quotaTotal(client, "STORY"),
    statics: quotaTotal(client, "STATIC"),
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
    gstin: orNull(f.gstin.toUpperCase()),
    panNumber: orNull(f.panNumber.toUpperCase()),
    billingAddress: orNull(f.billingAddress),
    city: orNull(f.city),
    state: orNull(f.state),
    postalCode: orNull(f.postalCode),
    monthlyRetainer: Number(f.monthlyRetainer) || 0,
  };
}

/** Field-level problems, keyed by field name. Empty when the form is valid. */
export function validateClientForm(f: FormState): Partial<Record<keyof FormState, string>> {
  const errors: Partial<Record<keyof FormState, string>> = {};
  if (!f.companyName.trim()) errors.companyName = "Company name is required";
  if (f.email.trim() && !EMAIL_PATTERN.test(f.email.trim())) errors.email = "Enter a valid email address";
  if (!isValidPhone(f.phone)) errors.phone = PHONE_ERROR;
  if (f.websiteUrl.trim() && !safeHttpUrl(f.websiteUrl.trim())) errors.websiteUrl = "Enter a full address starting with http:// or https://";
  if (f.gstin.trim() && !isValidGstin(f.gstin.trim().toUpperCase())) errors.gstin = "Enter a valid 15-character GSTIN";
  if (f.panNumber.trim() && !isValidPan(f.panNumber.trim().toUpperCase())) errors.panNumber = "Enter a valid 10-character PAN";
  if (f.postalCode.trim() && !/^\d{6}$/.test(f.postalCode.trim())) errors.postalCode = "PIN code must be 6 digits";
  if (f.monthlyRetainer.trim() && !(Number(f.monthlyRetainer) >= 0)) errors.monthlyRetainer = "Enter an amount of 0 or more";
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
  // What the form was opened with. Not read from `client`, which may be refetched while the dialog is open.
  const [initial, setInitial] = useState<FormState>(form);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});

  // Re-seed from the latest saved client every time the dialog opens.
  useEffect(() => {
    if (open) {
      const seed = fromClient(client);
      setForm(seed);
      setInitial(seed);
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
    const data = buildClientUpdate(form);
    // Quotas are only rewritten when one of their numbers was changed.
    const before = fromClient(client);
    if (QUOTA_FIELDS.some(({ key }) => form[key] !== before[key])) {
      data.deliverableQuotas = QUOTA_FIELDS.filter(({ key }) => Number(form[key]) > 0).map(({ kind, key, label }) => ({
        type: kind,
        label: client.deliverableQuotas?.find((q) => quotaKind(q.type) === kind)?.label || label,
        monthlyQuota: Math.floor(Number(form[key])),
      }));
    }
    onSave(data);
  };

  const stateCode = stateCodeFromName(form.state);
  const textField = (key: keyof FormState, label: string, placeholder = "", type = "text") => (
    <div className="space-y-1.5">
      <Label htmlFor={`edit-${key}`}>{label}</Label>
      <Input
        id={`edit-${key}`}
        type={type}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
        placeholder={placeholder}
        aria-invalid={!!errors[key]}
        {...(type === "number" ? { min: 0 } : {})}
      />
      {errors[key] && <p className="text-xs text-destructive">{errors[key]}</p>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={valuesChanged(initial, form)}>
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
          <div className="space-y-3 pt-2 border-t border-border">
            <p className="text-sm font-semibold">Billing Details</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {textField("gstin", "GSTIN", "15-character GSTIN")}
              {textField("panNumber", "PAN", "ABCDE1234F")}
            </div>
            {textField("billingAddress", "Billing Address", "Street, area")}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {textField("city", "City")}
              <div className="space-y-1.5">
                <Label htmlFor="edit-state">State</Label>
                <Select
                  value={stateCode || NO_STATE}
                  onValueChange={(code) => set("state", code && code !== NO_STATE ? GST_STATE_CODES[code] : "")}
                >
                  <SelectTrigger id="edit-state"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_STATE}>Not set</SelectItem>
                    {Object.entries(GST_STATE_CODES).map(([code, name]) => (
                      <SelectItem key={code} value={code}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {textField("postalCode", "PIN Code", "6 digits")}
              {textField("monthlyRetainer", "Monthly Retainer (₹)", "0", "number")}
            </div>
          </div>
          <div className="space-y-3 pt-2 border-t border-border">
            <p className="text-sm font-semibold">Monthly Deliverables</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {QUOTA_FIELDS.map(({ key, label }) => (
                <div key={key}>{textField(key, label, "0", "number")}</div>
              ))}
            </div>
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
