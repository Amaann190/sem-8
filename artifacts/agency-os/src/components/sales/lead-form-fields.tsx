import { Controller, type Control, type FieldErrors, type UseFormRegister, type UseFormSetValue } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/ui/field";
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

      <Field label="Lead Title" error={errors.title?.message}>
        <Input
          {...register("title", { validate: (v) => v.trim().length > 0 || "Title is required" })}
          placeholder="Social Media Management"
        />
      </Field>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Company Name">
          <Input {...register("companyName")} placeholder="Acme Inc" />
        </Field>
        <Field label="Contact Name">
          <Input {...register("contactName")} placeholder="Jane Doe" />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Value (₹)" error={errors.value?.message}>
          <Input
            {...register("value", { validate: (v) => validateLeadValue(v) ?? true })}
            type="number" min={0} step="any" placeholder="50000"
          />
        </Field>
        <Field label="Stage">
          <Controller control={control} name="stage" render={({ field }) => (
            <Select value={field.value || "LEAD"} onValueChange={(v) => field.onChange(v ?? "LEAD")} disabled={stageLocked}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {STAGES.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
              </SelectContent>
            </Select>
          )} />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Email" error={errors.email?.message}>
          <Input
            {...register("email", {
              validate: (v) => !v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) || "Enter a valid email",
            })}
            type="email" placeholder="lead@company.com"
          />
        </Field>
        <Field label="Phone Number">
          <Input {...register("phone")} type="tel" placeholder="+91 98765 43210" />
        </Field>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Expected Close Date">
          <Input {...register("expectedCloseDate")} type="date" />
        </Field>
      </div>

      {/* Next Call Scheduling */}
      <Field
        label={<><Phone className="h-3.5 w-3.5" /> Schedule Next Call</>}
        labelClassName="text-info font-semibold"
        hint="On that day, this lead will appear in the Sales Tasks tab with a reminder."
        className="p-3 rounded-lg bg-info/5 border border-info/20"
      >
        <Input
          {...register("nextCallDate")}
          type="date"
          className="border-info/30 focus-visible:ring-info/50"
          min={todayIST()}
        />
      </Field>

      <Field label="Description / Research Notes">
        <Textarea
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
      </Field>

      <Field label="Internal Notes">
        <Textarea
          {...register("notes")}
          rows={3}
          placeholder="Follow-up after demo, waiting for budget approval…"
          className="text-xs resize-y"
        />
      </Field>
    </div>
  );
}
