import { useState } from "react";
import { Check, Copy, KeyRound, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { copyText } from "@/components/content/clipboard";

interface TemporaryPasswordDialogProps {
  /** Name of the person whose password was reset. */
  userName: string;
  /** The one-time password; `null` keeps the dialog closed. It is never stored anywhere but this component's props. */
  password: string | null;
  onClose: () => void;
}

/**
 * Shows the temporary password from an admin reset exactly once. Closing the dialog drops it: the server keeps only
 * a hash, so it cannot be shown again (reset the password again to get a new one).
 */
export function TemporaryPasswordDialog({ userName, password, onClose }: TemporaryPasswordDialogProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!password) return;
    if (await copyText(password)) {
      setCopied(true);
      toast.success("Temporary password copied");
    } else {
      toast.error("Could not copy. Select the password and copy it by hand.");
    }
  };

  const close = () => {
    setCopied(false);
    onClose();
  };

  return (
    <Dialog open={password !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-md" data-testid="temporary-password-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-primary" /> Temporary password for {userName}
          </DialogTitle>
          <DialogDescription>
            Give this to {userName} privately. They are signed out everywhere and must choose a new password the next
            time they sign in.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2">
          <code
            className="flex-1 rounded-lg border border-border bg-muted px-3 py-2.5 font-mono text-base tracking-wide select-all break-all"
            aria-label="Temporary password"
            data-testid="temporary-password-value"
          >
            {password}
          </code>
          <Button type="button" variant="outline" onClick={copy} className="gap-1.5 shrink-0" data-testid="copy-temporary-password">
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>

        <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <TriangleAlert className="h-4 w-4 shrink-0 mt-px" aria-hidden="true" />
          <span>
            This password is shown only once. It is not saved anywhere you can read it again, so copy it now. If it is
            lost, reset the password again.
          </span>
        </div>

        <DialogFooter>
          <Button type="button" onClick={close}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
