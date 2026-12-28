import { useConfirm } from "@/components/common/confirm-dialog";
import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { Share2, Plus, Link2, Copy, Check, RefreshCw, Power, ExternalLink, Trash2 } from "lucide-react";
import { buildShareUrl } from "./content-constants";
import { errorMessage } from "@/lib/api-fetch";
import { copyText } from "./clipboard";
import { useShareLinkActions } from "./use-content-api";

export interface ShareRow {
  id: string;
  shareToken?: string | null;
  label?: string | null;
  isRevoked?: string | boolean | null;
  expiresAt?: string | null;
}

interface ContentShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  onClientIdChange: (clientId: string) => void;
  clients: Array<{ id: string; companyName: string }>;
  clientsLoading: boolean;
  clientName: string;
  existingShares: ShareRow[] | undefined;
  shareMutation: { mutate: (vars: { data: { clientId: string; label?: string; expiresAt?: string } }) => void; isPending: boolean };
  refetchShares: () => void;
}

export function ContentShareDialog({
  open,
  onOpenChange,
  clientId,
  onClientIdChange,
  clients,
  clientsLoading,
  clientName,
  existingShares,
  shareMutation,
  refetchShares,
}: ContentShareDialogProps) {
  const confirmAction = useConfirm();
  const [shareFormLabel, setShareFormLabel] = useState("");
  const [shareFormExpiry, setShareFormExpiry] = useState("");
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);
  const [isRegeneratingShareId, setIsRegeneratingShareId] = useState<string | null>(null);

  // The server keeps a working link: asking again only updates its label or expiry. A revoked one gets a new token.
  const hasActiveLink = Boolean(existingShares?.some((s) => !(s.isRevoked === true || s.isRevoked === "true")));

  const handleGenerateShare = async () => {
    if (!clientId) {
      toast.error("Choose a client first");
      return;
    }
    if (shareMutation.isPending) return;
    const label = shareFormLabel.trim();
    shareMutation.mutate({
      data: {
        clientId,
        label: label || (hasActiveLink ? undefined : `${clientName || "Client"} Content Calendar`),
        // The link works through the whole of the chosen day (IST).
        expiresAt: shareFormExpiry ? `${shareFormExpiry}T23:59:59+05:30` : undefined,
      },
    });
    setShareFormLabel("");
    setShareFormExpiry("");
  };

  const shareActions = useShareLinkActions(() => refetchShares());

  const handleRegenerateShare = async (shareId: string) => {
    if (!(await confirmAction({
      title: "Replace this share link?",
      description: "A link you already sent to the client stops working.",
      confirmLabel: "Replace link",
    }))) return;
    setIsRegeneratingShareId(shareId);
    try {
      await shareActions.regenerate.mutateAsync(shareId);
      toast.success("New secure link generated! Previous link has been revoked.");
    } catch (e) {
      toast.error(errorMessage(e, "Failed to regenerate share link"));
    } finally {
      setIsRegeneratingShareId(null);
    }
  };

  const handleToggleRevokeShare = async (shareId: string, currentRevoked: boolean) => {
    try {
      await shareActions.setRevoked.mutateAsync({ id: shareId, isRevoked: !currentRevoked });
      toast.success(currentRevoked ? "Share link reactivated" : "Share link disabled");
    } catch (e) {
      toast.error(errorMessage(e, "Failed to update link"));
    }
  };

  const handleDeleteShare = async (shareId: string) => {
    try {
      await shareActions.remove.mutateAsync(shareId);
      toast.success("Share link deleted");
    } catch (e) {
      toast.error(errorMessage(e, "Failed to delete share link"));
    }
  };

  const handleCopy = async (shareId: string, shareUrl: string) => {
    if (!(await copyText(shareUrl))) {
      toast.error("Clipboard access was blocked. Please copy the link manually.");
      return;
    }
    setCopiedShareId(shareId);
    toast.success("Share link copied!");
    setTimeout(() => setCopiedShareId(null), 2500);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-w-[calc(100%-1.5rem)] w-full max-h-[85dvh] sm:max-h-[90dvh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-5">
        <DialogHeader className="pr-6">
          <DialogTitle className="text-base sm:text-xl font-bold flex items-center gap-2 text-foreground break-words leading-snug">
            <Share2 className="h-5 w-5 text-primary shrink-0" />
            <span className="break-words min-w-0">Calendar Sharing{clientName ? ` — ${clientName}` : ""}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Client calendar</Label>
          <Select
            value={clientId || "__none__"}
            onValueChange={(value: string) => {
              onClientIdChange(value === "__none__" ? "" : value);
              setShareFormLabel("");
            }}
          >
            <SelectTrigger aria-label="Client calendar" disabled={clientsLoading || clients.length === 0}>
              <SelectValue placeholder={clientsLoading ? "Loading clients…" : "Choose a client"} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">Choose a client</SelectItem>
              {clients.map((client) => (
                <SelectItem key={client.id} value={client.id}>{client.companyName}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Each secure link is limited to one client’s calendar.
          </p>
          {!clientsLoading && clients.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No clients are available to share. Enable Clients access or add existing client content first.
            </p>
          )}
        </div>

        {/* New Share Form */}
        <div className="bg-slate-50 dark:bg-slate-900/80 border border-border rounded-xl p-3.5 sm:p-4 space-y-3.5 w-full min-w-0 overflow-hidden">
          <h3 className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-foreground">
            <Plus className="h-4 w-4 text-primary shrink-0" /> {hasActiveLink ? "Update Link Label / Expiry" : "Generate Secure Link"}
          </h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {hasActiveLink
              ? "This client has one active link, and it keeps working when you change its label or expiry. Use Regen below to replace it."
              : "Each client has one link at a time."}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full">
            <div className="space-y-1.5 min-w-0 w-full">
              <Label className="text-xs font-semibold">Link Label</Label>
              <Input aria-label="Link Label"
                className="text-xs w-full"
                placeholder={`${clientName || "Client"} Content Calendar`}
                value={shareFormLabel}
                onChange={(e) => setShareFormLabel(e.target.value)}
              />
            </div>
            <div className="space-y-1.5 min-w-0 w-full">
              <Label className="text-xs font-semibold">Expiration Date (Optional)</Label>
              <Input aria-label="Expiration Date (Optional)"
                className="text-xs w-full"
                type="date"
                value={shareFormExpiry}
                onChange={(e) => setShareFormExpiry(e.target.value)}
              />
            </div>
          </div>
          <Button
            onClick={handleGenerateShare}
            disabled={shareMutation.isPending || !clientId || (hasActiveLink && !shareFormLabel.trim() && !shareFormExpiry)}
            className="w-full sm:w-auto gap-1.5 btn-micro-anim text-xs font-semibold"
          >
            <Link2 className="h-4 w-4 shrink-0" />
            {shareMutation.isPending ? "Saving..." : hasActiveLink ? "Update Link" : "Generate Secure Link"}
          </Button>
        </div>

        {/* Existing Links List */}
        <div className="space-y-3 min-w-0 w-full overflow-hidden">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
            <span>Active Share Link ({existingShares?.length ?? 0})</span>
            <span className="text-xs text-muted-foreground font-normal">No login required for clients</span>
          </h3>

          {!clientId ? (
            <p className="text-xs text-muted-foreground italic py-2">Choose a client above to view or create its share link.</p>
          ) : existingShares && existingShares.length > 0 ? (
            <div className="space-y-3 max-h-[360px] overflow-y-auto overflow-x-hidden pr-1 w-full">
              {existingShares.map((share) => {
                // Non-managers do not receive the token; never fall back to the row id.
                const token: string = share.shareToken || "";
                const shareUrl = token ? buildShareUrl(token) : "";
                const isRevoked = share.isRevoked === true || share.isRevoked === "true";

                return (
                  <div
                    key={share.id}
                    className={cn(
                      "border rounded-xl p-3.5 sm:p-4 space-y-3 transition-colors min-w-0 w-full overflow-hidden",
                      isRevoked ? "bg-red-50/50 border-red-200 dark:bg-red-950/20" : "bg-card border-border"
                    )}
                  >
                    {/* Header line of card */}
                    <div className="flex items-center justify-between gap-2 flex-wrap w-full min-w-0">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <p className="text-xs sm:text-sm font-bold text-foreground break-words min-w-0">
                          {share.label || "Shared Calendar"}
                        </p>
                        {isRevoked && (
                          <Badge variant="destructive" className="text-xs px-1.5 py-0 shrink-0">Revoked</Badge>
                        )}
                        {share.expiresAt && (
                          <Badge variant="outline" className="text-xs px-1.5 py-0 shrink-0">
                            Expires: {format(new Date(share.expiresAt), "MMM d, yyyy")}
                          </Badge>
                        )}
                      </div>
                    </div>

                    {/* URL display box with break-all to prevent horizontal overflow */}
                    <div className="bg-slate-100/80 dark:bg-slate-900/90 border border-border/70 rounded-lg p-2 sm:p-2.5 w-full min-w-0 overflow-hidden">
                      <p className="text-xs sm:text-xs text-muted-foreground font-mono break-all select-all leading-normal">
                        {shareUrl || "Link hidden: only managers can see the share link."}
                      </p>
                    </div>

                    {/* Action buttons section - flex wrapped nicely */}
                    <div className="flex items-center gap-2 flex-wrap w-full pt-0.5 justify-start sm:justify-end">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!shareUrl}
                        onClick={() => handleCopy(share.id, shareUrl)}
                        className="h-8 px-2.5 text-xs gap-1.5 flex-1 sm:flex-none"
                      >
                        {copiedShareId === share.id ? <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
                        Copy Link
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleRegenerateShare(share.id)}
                        disabled={isRegeneratingShareId === share.id || shareActions.regenerate.isPending}
                        title="Generate a new secure token and revoke old one"
                        className="h-8 px-2.5 text-xs gap-1.5 text-slate-700 dark:text-slate-200 flex-1 sm:flex-none"
                      >
                        <RefreshCw className={cn("h-3.5 w-3.5 shrink-0", isRegeneratingShareId === share.id && "animate-spin")} />
                        Regen
                      </Button>

                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleToggleRevokeShare(share.id, isRevoked)}
                        disabled={shareActions.setRevoked.isPending}
                        className={cn("h-8 px-2.5 text-xs gap-1.5 flex-1 sm:flex-none", isRevoked ? "text-emerald-700 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30" : "text-amber-700 dark:text-amber-400 hover:text-amber-700 hover:bg-amber-50 dark:hover:bg-amber-950/30")}
                      >
                        <Power className="h-3.5 w-3.5 shrink-0" />
                        {isRevoked ? "Enable" : "Revoke"}
                      </Button>

                      <a
                        href={shareUrl || undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-8 px-2.5 text-xs gap-1.5 text-primary flex-1 sm:flex-none")}
                      >
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        Open
                      </a>

                      <Button aria-label="Delete Share Link"
                        size="sm"
                        variant="ghost"
                        disabled={shareActions.remove.isPending}
                        onClick={async () => { if (await confirmAction({ title: "Delete this share link?", description: "Anyone using the link will lose access.", confirmLabel: "Delete link" })) handleDeleteShare(share.id); }}
                        className="h-8 px-2 text-xs text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        title="Delete Share Link"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground italic py-2">No share link generated yet for this client.</p>
          )}
        </div>

        <DialogFooter className="pt-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
