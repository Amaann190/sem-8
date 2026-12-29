import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskTitle?: string;
  reason: string;
  onReasonChange: (text: string) => void;
  onConfirm: () => void;
  isPending: boolean;
}

export function RejectTaskDialog({ open, onOpenChange, taskTitle, reason, onReasonChange, onConfirm, isPending }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject Task Request</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <p className="text-sm text-muted-foreground">
            Provide optional remarks for rejecting the task request <strong>"{taskTitle}"</strong>.
          </p>
          <Field label="Rejection Remarks">
            <Textarea
              placeholder="Remarks why this is rejected..."
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              rows={3}
            />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="destructive" onClick={onConfirm} disabled={isPending} className="font-semibold">
              Confirm Rejection
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
