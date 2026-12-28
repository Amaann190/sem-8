import { Controller, type Control, type FieldErrors, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { Phone } from "lucide-react";
import { todayIST } from "@/lib/ist";
import { STAGES } from "./sales-config";
import { validateLeadValue, type LeadFormValues } from "./lead-logic";

interface Props {
  register: UseFormRegister<LeadFormValues>;
  control: Control<LeadFormValues>;
  setValue: UseFormSetValue<LeadFormValues>;
  errors: FieldErrors<LeadFormValues>;
  isEdit?: boolean;
  /** A converted lead has its client already, so its stage stays Won. */
  stageLocked?: boolean;
}

/** Shared by the create and edit lead dialogs. */
export function LeadFormFields({ register, control, setValue, errors, isEdit = false, stageLocked = false }: Props) {
  return (
    <div className="space-y-4">
      {!isEdit && (
        <WriteWithAI
          context="lead"
          onFill={(fields) => {
            const text = (key: string): string | undefined => {
              const v = fields[key];
              return typeof v === "string" && v ? v : undefined;
            };
            const set = (key: "title" | "companyName" | "contactName" | "email" | "phone") => {
              const v = text(key);
              if (v) setValue(key, v, { shouldDirty: true });
            };
            set("title"); set("companyName"); set("contactName"); set("email"); set("phone");
            if (fields.value != null && fields.value !== "" && Number.isFinite(Number(fields.value))) {
              setValue("value", String(Number(fields.value)), { shouldDirty: true });
            }
            const stage = text("stage");
            if (stage && STAGES.some((s) => s.key === stage)) setValue("stage", stage, { shouldDirty: true });
          }}
        />
      )}

      <div className="space-y-1.5">
        <Label>Lead Title</Label>
        <Input aria-label="Lead Title"
          {...register("title", { validate: (v) => v.trim().length > 0 || "Title is required" })}
          placeholder="Social Media Management"
          aria-invalid={!!errors.title}
        />
        {errors.title && <p className="text-xs text-destructive">{errors.title.message}</p>}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Company Name</Label>
          <Input aria-label="Company Name" {...register("companyName")} placeholder="Acme Inc" />
        </div>
        <div className="space-y-1.5">
          <Label>Contact Name</Label>
          <Input aria-label="Contact Name" {...register("contactName")} placeholder="Jane Doe" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Value (₹)</Label>
          <Input aria-label="Value (₹)"
            {...register("value", { validate: (v) => validateLeadValue(v) ?? true })}
            type="number" min={0} step="any" placeholder="50000"
            aria-invalid={!!errors.value}
          />
          {errors.value && <p className="text-xs text-destructive">{errors.value.message}</p>}
        </div>
        <div className="space-y-1.5">
          <Label>Stage</Label>
          <Controller control={control} name="stage" render={({ field }) => (
            <Select value={field.value || "LEAD"} onValueChange={(v) => field.onChange(v ?? "LEAD")} disabled={stageLocked}>
              <SelectTrigger aria-label="Stage"><SelectValue /></SelectTrigger>
              <SelectContent>
                {STAGES.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          )} />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Email</Label>
          <Input aria-label="Email"
            {...register("email", {
              validate: (v) => !v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) || "Enter a valid email",
            })}
            type="email" placeholder="lead@company.com" aria-invalid={!!errors.email}
          />
          {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
        </div>
        <div className="space-y-1.5">
          <Label>Phone Number</Label>
          <Input aria-label="Phone Number" {...register("phone")} type="tel" placeholder="+91 98765 43210" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Expected Close Date</Label>
          <Input aria-label="Expected Close Date" {...register("expectedCloseDate")} type="date" />
        </div>
      </div>

      {/* Next Call Scheduling */}
      <div className="space-y-1.5 p-3 rounded-lg bg-blue-50/50 border border-blue-100">
        <Label className="flex items-center gap-2 text-blue-700 font-semibold">
          <Phone className="h-3.5 w-3.5" />
          Schedule Next Call
        </Label>
        <Input aria-label="Schedule Next Call"
          {...register("nextCallDate")}
          type="date"
          className="border-blue-200 focus-visible:ring-blue-300"
          min={todayIST()}
        />
        <p className="text-xs text-blue-500/80">
          On that day, this lead will appear in the Sales Tasks tab with a reminder.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label>Description / Research Notes</Label>
        <Textarea aria-label="Description / Research Notes"
          {...register("description")}
          rows={6}
          placeholder={`• Company Location: Mumbai, Maharashtra
• Industry: Digital Marketing
• Looking for Website + Social Media Management
• Budget approximately ₹80,000/month
• Decision maker: Marketing Manager
• Best time to call: 3 PM – 5 PM
• Competitors: XYZ Agency`}
          className="text-xs resize-y w-full whitespace-pre-wrap font-mono sm:font-sans"
        />
      </div>

      <div className="space-y-1.5">
        <Label>Internal Notes</Label>
        <Textarea aria-label="Internal Notes"
          {...register("notes")}
          rows={3}
          placeholder="Follow-up after demo, waiting for budget approval…"
          className="text-xs resize-y"
        />
      </div>
    </div>
  );
}
