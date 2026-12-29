import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getListUsersQueryKey } from "@workspace/api-client-react";
import { Loader2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { ApiError, apiJson, errorMessage } from "@/lib/api-fetch";
import { payPatch, toPayForm, validatePayForm, type PayDetails, type PayForm, type PayFormErrors } from "./pay-details-logic";

interface PayDetailsDialogProps {
  /** The employee being edited; `null` keeps the dialog closed. */
  employee: { userId: string; name: string } | null;
  onClose: () => void;
}

/** Salary, bank account, IFSC and PAN of one employee. Only payroll managers can open it. */
export function PayDetailsDialog({ employee, onClose }: PayDetailsDialogProps) {
  const confirmAction = useConfirm();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const close = async () => {
    if (saving) return; // the save decides what happens next
    if (dirty && !(await confirmAction({
      title: "Discard unsaved changes?",
      description: "The pay details you typed have not been saved.",
      confirmLabel: "Discard",
    }))) return;
    setDirty(false);
    onClose();
  };

  return (
    <Dialog open={employee !== null} onOpenChange={(open) => { if (!open) void close(); }}>
      <DialogContent className="max-w-md" data-testid="pay-details-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-primary" /> Pay details for {employee?.name}
          </DialogTitle>
          <DialogDescription>
            Used for every month that is not finalized yet. Finalized payslips do not change.
          </DialogDescription>
        </DialogHeader>
        {employee && (
          <PayDetailsLoader
            key={employee.userId}
            userId={employee.userId}
            onDirtyChange={setDirty}
            onSavingChange={setSaving}
            onCancel={() => void close()}
            onSaved={() => { setDirty(false); onClose(); }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface FormCallbacks {
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}

function PayDetailsLoader({ userId, ...callbacks }: { userId: string } & FormCallbacks) {
  const { data, error, refetch } = useQuery({
    queryKey: ["pay-details", userId],
    gcTime: 0, // always open with what is saved now
    queryFn: ({ signal }) => apiJson<PayDetails>(`/api/payroll/${encodeURIComponent(userId)}/pay-details`, { signal }),
  });
  if (data) return <PayDetailsForm details={data} {...callbacks} />;
  if (error) return <LoadErrorState title="Could not load the pay details" error={error} onRetry={() => void refetch()} className="py-8" />;
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> Loading pay details...
    </div>
  );
}

function PayDetailsForm({ details, onDirtyChange, onSavingChange, onCancel, onSaved }: { details: PayDetails } & FormCallbacks) {
  const qc = useQueryClient();
  // What was loaded when the form opened: a background refetch must not change what counts as an edit.
  const [before] = useState(details);
  const [form, setForm] = useState<PayForm>(() => toPayForm(details));
  const [errors, setErrors] = useState<PayFormErrors>({});
  const [saving, setSavingState] = useState(false);
  const setSaving = (value: boolean) => {
    setSavingState(value);
    onSavingChange(value);
  };

  // Once this form is gone the dialog may show somebody else: a late answer must then leave it alone.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onDirtyChange(false);
      onSavingChange(false);
    };
    // Both callbacks are state setters of the dialog, which never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = <K extends keyof PayForm>(key: K, value: PayForm[K]) => {
    const next = { ...form, [key]: value };
    setForm(next);
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    onDirtyChange(Object.keys(payPatch(before, next)).length > 0);
  };

  const save = async () => {
    if (saving) return;
    const found = validatePayForm(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const patch = payPatch(before, form);
    if (Object.keys(patch).length === 0) {
      onSaved();
      return;
    }
    setSaving(true);
    try {
      await apiJson(`/api/payroll/${encodeURIComponent(before.userId)}/pay-details`, { method: "PATCH", body: patch });
      void qc.invalidateQueries({ queryKey: ["payroll-summary"] });
      void qc.invalidateQueries({ queryKey: getListUsersQueryKey() }); // the Team page shows the salary too
      toast.success(`Pay details saved for ${before.name}`);
      if (mounted.current) onSaved();
    } catch (err) {
      const message = errorMessage(err, "Could not save the pay details");
      if (!mounted.current) {
        toast.error(`${before.name}: ${message}`);
        return;
      }
      const field = err instanceof ApiError ? err.field : undefined;
      if (field && field in form) setErrors({ [field]: message });
      else toast.error(message);
      setSaving(false);
    }
  };

  const field = (
    key: "monthlySalary" | "bankAccountNo" | "bankIfsc" | "panNumber",
    label: string,
    opts: { placeholder?: string; disabled?: boolean; hint?: ReactNode; className?: string; inputMode?: "decimal" } = {},
  ) => (
    <div className="space-y-1.5">
      <Label htmlFor={`pay-${key}`}>{label}</Label>
      <Input
        id={`pay-${key}`}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
        type="text"
        inputMode={opts.inputMode}
        autoComplete="off"
        placeholder={opts.placeholder}
        disabled={opts.disabled || saving}
        className={opts.className}
        aria-invalid={!!errors[key]}
        aria-describedby={errors[key] ? `pay-${key}-error` : undefined}
      />
      {opts.hint && <p className="text-xs text-muted-foreground">{opts.hint}</p>}
      {errors[key] && <p id={`pay-${key}-error`} role="alert" className="text-xs text-destructive">{errors[key]}</p>}
    </div>
  );

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {field("monthlySalary", "Monthly salary (INR)", {
        // Not type="number": the browser hands over "" for text it cannot read ("48000/-"), which would save 0.
        inputMode: "decimal",
        placeholder: "0",
        disabled: !before.canEditSalary,
        hint: before.canEditSalary ? undefined : "Only a Super Admin can change the salary.",
      })}
      <div className="space-y-2">
        {field("bankAccountNo", "Bank account number", {
          placeholder: before.bankAccountNo ? `Saved: ${before.bankAccountNo}` : "Not provided",
          disabled: form.removeAccount || !before.canEditBank,
          className: "font-mono",
          hint: !before.canEditBank ? "This person has a manager-level role or admin access. Only a Super Admin can change their pay details." : before.bankAccountNo ? "Leave empty to keep the saved account." : undefined,
        })}
        {before.bankAccountNo && before.canEditBank && (
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={form.removeAccount} disabled={saving} onCheckedChange={(v) => set("removeAccount", Boolean(v))} />
            Remove the saved account number
          </label>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {field("bankIfsc", "IFSC", { placeholder: "HDFC0001234", disabled: !before.canEditBank, className: "font-mono uppercase" })}
        {field("panNumber", "PAN", { placeholder: "ABCDE1234F", disabled: !before.canEditBank, className: "font-mono uppercase" })}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button type="submit" disabled={saving || !(before.canEditSalary || before.canEditBank)}>{saving ? "Saving..." : "Save"}</Button>
      </DialogFooter>
    </form>
  );
}
