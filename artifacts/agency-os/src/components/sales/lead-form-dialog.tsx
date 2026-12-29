import { useEffect } from "react";
import { useForm } from "react-hook-form";
import type { Lead } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Edit2 } from "lucide-react";
import { LeadFormFields } from "./lead-form-fields";
import { EMPTY_LEAD_FORM, leadToForm, type LeadFormValues } from "./lead-logic";

/** Create (lead = null) or edit a lead. The form is re-seeded every time the dialog opens. */
export function LeadFormDialog({
  open, onOpenChange, lead, saving, onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lead: Lead | null;
  saving: boolean;
  onSubmit: (values: LeadFormValues, leadId: string | null) => void;
}) {
  const { register, control, setValue, handleSubmit, reset, formState: { errors, isDirty } } = useForm<LeadFormValues>({
    defaultValues: EMPTY_LEAD_FORM,
  });

  useEffect(() => {
    if (open) reset(lead ? leadToForm(lead) : EMPTY_LEAD_FORM);
  }, [open, lead, reset]);

  const isEdit = !!lead;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={isDirty}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isEdit && <Edit2 className="h-4 w-4" />}
            {isEdit ? "Edit Lead" : "New Lead"}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit((values) => onSubmit(values, lead?.id ?? null))} className="mt-2">
          <LeadFormFields register={register} control={control} setValue={setValue} errors={errors} isEdit={isEdit} stageLocked={!!lead?.convertedClientId && lead.stage === "WON"} />
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving} data-testid="save-lead-btn">
              {isEdit ? "Save Changes" : "Add Lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
