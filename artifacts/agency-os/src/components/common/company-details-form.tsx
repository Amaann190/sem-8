/**
 * Settings > Company: the issuer details printed on every invoice, quotation and purchase order
 * (legal name, address, GSTIN, PAN, bank, UPI, logo). Saved with `PUT /api/settings/company`.
 *
 * This component renders no <form> element (it sits inside the settings page's own form) and
 * swallows Enter in text inputs, so saving here never submits the other settings.
 */
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Building2, Landmark, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  COMPANY_GSTIN_WARNING, EMPTY_COMPANY, useCompanySettings, useSaveCompanySettings, type CompanySettings,
} from "@/hooks/use-company-settings";
import { GST_STATE_CODES, isValidGstin, isValidIfsc, isValidPan, hasCompanyState } from "@/lib/money";
import { getAuthToken } from "@/lib/auth-session";

const NO_STATE = "__none__";

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-[11px] text-destructive mt-1">{message}</p> : null;
}

export function CompanyDetailsForm({ canEdit }: { canEdit: boolean }) {
  const { data, isLoading, isError, error, refetch } = useCompanySettings();
  const save = useSaveCompanySettings();
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const { register, handleSubmit, reset, setValue, watch, formState: { errors, isDirty } } = useForm<CompanySettings>({
    defaultValues: EMPTY_COMPANY,
  });

  useEffect(() => {
    if (data) reset(data);
  }, [data, reset]);

  const values = watch();
  const gstinMissing = !values.gstin?.trim();

  const onSubmit = handleSubmit(async (form) => {
    if (!canEdit) return;
    const clean: CompanySettings = {
      ...form,
      gstin: form.gstin.trim().toUpperCase(),
      pan: form.pan.trim().toUpperCase(),
      ifsc: form.ifsc.trim().toUpperCase(),
      stateCode: form.stateCode.trim(),
      upiId: form.upiId.trim(),
    };
    try {
      const saved = await save.mutateAsync(clean);
      reset(saved);
      toast.success("Company details saved");
    } catch (err: any) {
      toast.error(err?.message || "Could not save company details");
    }
  });

  async function uploadLogo(file: File) {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const token = getAuthToken();
      const res = await fetch("/api/uploads", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: fd,
      });
      if (!res.ok) throw new Error("Upload failed");
      const body = await res.json();
      if (!body?.url) throw new Error("Upload failed");
      setValue("logoUrl", body.url, { shouldDirty: true });
      toast.success("Logo uploaded: save to keep it");
    } catch (err: any) {
      toast.error(err?.message || "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  if (isLoading) {
    return <div className="text-sm text-muted-foreground p-6 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading company details…</div>;
  }
  if (isError) {
    return (
      <div className="p-6 text-sm space-y-2">
        <p className="text-destructive">{(error as Error)?.message || "Could not load company details."}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
      </div>
    );
  }

  const field = (label: string, name: keyof CompanySettings, opts: { placeholder?: string; mono?: boolean; rules?: Parameters<typeof register>[1]; span2?: boolean } = {}) => (
    <div className={`space-y-1.5 ${opts.span2 ? "md:col-span-2" : ""}`}>
      <Label className="text-xs font-medium">{label}</Label>
      <Input
        {...register(name, opts.rules)}
        disabled={!canEdit}
        placeholder={opts.placeholder}
        className={`h-10 ${opts.mono ? "font-mono uppercase" : ""}`}
        data-testid={`company-${name}`}
      />
      <FieldError message={errors[name]?.message as string | undefined} />
    </div>
  );

  return (
    <div
      className="space-y-6"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") e.preventDefault();
      }}
    >
      <Card className="shadow-xs border border-border">
        <CardHeader className="pb-4">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Building2 className="h-4 w-4 text-primary" /> Company details
          </CardTitle>
          <CardDescription className="text-xs">
            Printed as the issuer on every invoice, quotation and purchase order, and in Excel / CSV exports. All fields are optional, but a tax invoice needs the legal name and GSTIN.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {gstinMissing && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs font-semibold text-destructive">
              {COMPANY_GSTIN_WARNING}: invoices will print this warning until you add the GSTIN below.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field("Legal name", "legalName", { placeholder: "As on your GST registration", span2: true })}
            {field("GSTIN", "gstin", {
              placeholder: "15-character GSTIN",
              mono: true,
              rules: { validate: (v: string) => isValidGstin(v) || "Enter a valid 15-character GSTIN (state code, 5 letters, 4 digits, letter, digit, letter, digit)" },
            })}
            {field("PAN", "pan", {
              placeholder: "10-character PAN",
              mono: true,
              rules: { validate: (v: string) => isValidPan(v) || "Enter a valid 10-character PAN (e.g. ABCDE1234F)" },
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field("Address", "address", { placeholder: "Street, area", span2: true })}
            {field("City", "city")}
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">State (decides CGST + SGST vs IGST)</Label>
              <Select
                value={values.stateCode && GST_STATE_CODES[values.stateCode] ? values.stateCode : NO_STATE}
                onValueChange={(code) => {
                  if (code === NO_STATE) {
                    setValue("state", "", { shouldDirty: true });
                    setValue("stateCode", "", { shouldDirty: true });
                  } else {
                    setValue("state", GST_STATE_CODES[code], { shouldDirty: true });
                    setValue("stateCode", code, { shouldDirty: true });
                  }
                }}
                disabled={!canEdit}
              >
                <SelectTrigger className="h-10" data-testid="company-state"><SelectValue placeholder="Select state" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_STATE}>Not set</SelectItem>
                  {Object.entries(GST_STATE_CODES).map(([code, name]) => (
                    <SelectItem key={code} value={code}>{code} - {name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!hasCompanyState(values) && (
                <p className="text-[11px] font-medium text-amber-700" role="alert" data-testid="company-state-warning">
                  State not set: invoices cannot tell intra-state from inter-state supply, so they default to CGST + SGST. Pick your state before issuing invoices.
                </p>
              )}
            </div>
            {field("PIN code", "pincode", {
              placeholder: "6 digits",
              rules: { validate: (v: string) => !v.trim() || /^\d{6}$/.test(v.trim()) || "PIN code must be 6 digits" },
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {field("Email", "email", {
              rules: { validate: (v: string) => !v.trim() || /^\S+@\S+\.\S+$/.test(v.trim()) || "Enter a valid email" },
            })}
            {field("Phone", "phone")}
            {field("Website", "website")}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Logo</Label>
            <div className="flex items-center gap-3 flex-wrap">
              {values.logoUrl ? <img src={values.logoUrl} alt="" className="h-12 w-12 rounded-md border border-border object-contain bg-background" /> : null}
              <Input
                {...register("logoUrl")}
                disabled={!canEdit}
                placeholder="Logo URL, or upload an image"
                className="h-10 max-w-md"
                data-testid="company-logoUrl"
              />
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadLogo(f);
                  e.target.value = "";
                }}
              />
              <Button type="button" variant="outline" size="sm" disabled={!canEdit || uploading} onClick={() => fileRef.current?.click()}>
                {uploading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1.5" />} Upload
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="shadow-xs border border-border">
        <CardHeader className="pb-4">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Landmark className="h-4 w-4 text-primary" /> Bank and payment details
          </CardTitle>
          <CardDescription className="text-xs">Printed in the payment block of invoices.</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {field("Bank name", "bankName")}
          {field("Account holder name", "bankAccountName")}
          {field("Account number", "bankAccountNumber", {
            rules: { validate: (v: string) => !v.trim() || /^\d{6,24}$/.test(v.trim()) || "Account number must be 6 to 24 digits" },
          })}
          {field("IFSC", "ifsc", {
            placeholder: "11 characters, e.g. HDFC0001234",
            mono: true,
            rules: { validate: (v: string) => isValidIfsc(v) || "Enter a valid 11-character IFSC (e.g. HDFC0001234)" },
          })}
          {field("UPI ID", "upiId", { placeholder: "name@bank" })}
        </CardContent>
      </Card>

      {canEdit ? (
        <div className="flex justify-end">
          <Button type="button" onClick={() => void onSubmit()} disabled={save.isPending || !isDirty} data-testid="company-save">
            {save.isPending ? "Saving…" : "Save company details"}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">You can view these details. Only users who can update settings can change them.</p>
      )}
    </div>
  );
}
