import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetClientQueryKey } from "@workspace/api-client-react";
import type { Client } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Copy, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirm } from "@/components/common/confirm-dialog";
import { apiJson } from "@/lib/api-fetch";
import { serverMessage } from "@/lib/server-error";
import { buildPortalUrl } from "@/lib/share-url";
import { formatDateOnly } from "@/lib/utils";
import { toISTDateString } from "@/lib/ist";

/** The client's public portal link (only client managers receive the token from the API). */
export function PortalLinkCard({ client }: { client: Client }) {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState(false);
  const { portalToken, portalTokenExpiresAt } = client as Client & { portalToken?: string | null; portalTokenExpiresAt?: string | null };
  const expired = !!portalTokenExpiresAt && new Date(portalTokenExpiresAt) < new Date();
  const url = portalToken ? buildPortalUrl(portalToken) : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Portal link copied");
    } catch {
      toast.error("Could not copy. Select the link and copy it by hand.");
    }
  };

  const createLink = async () => {
    if (busy) return;
    if (portalToken && !(await confirmAction({
      title: "Create a new portal link?",
      description: "The current link stops working. Send the client the new one.",
      confirmLabel: "Create new link",
      destructive: false,
    }))) return;
    setBusy(true);
    try {
      await apiJson(`/api/clients/${client.id}/portal-token/rotate`, { method: "POST" });
      await qc.invalidateQueries({ queryKey: getGetClientQueryKey(client.id) });
      toast.success("New portal link created");
    } catch (err) {
      toast.error(serverMessage(err, "Could not create the portal link"));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    if (busy) return;
    if (!(await confirmAction({
      title: "Turn off the portal link?",
      description: "The client's link stops working at once. You can create a new link later. A shared content calendar link is separate and keeps working; disable it under Share on the Content page.",
      confirmLabel: "Turn off link",
    }))) return;
    setBusy(true);
    try {
      await apiJson(`/api/clients/${client.id}/portal-token`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: getGetClientQueryKey(client.id) });
      toast.success("Portal link turned off");
    } catch (err) {
      toast.error(serverMessage(err, "Could not turn off the portal link"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Link2 className="h-4 w-4" /> Client Portal
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {portalToken ? (
          <>
            <input aria-label="Portal link" readOnly value={url} onFocus={(e) => e.target.select()}
              className="w-full px-2.5 py-1.5 rounded-lg border bg-muted/30 text-xs" />
            {portalTokenExpiresAt && (
              <p className={expired ? "text-destructive font-semibold" : "text-muted-foreground"}>
                {expired ? "Expired on " : "Valid until "}{formatDateOnly(toISTDateString(portalTokenExpiresAt))}
              </p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">No portal link yet. Create one to share progress and invoices with the client.</p>
        )}
        <div className="flex gap-2 flex-wrap">
          {portalToken && !expired && (
            <Button size="sm" className="h-7 text-xs gap-1" onClick={copy}>
              <Copy className="h-3 w-3" /> Copy link
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={createLink} disabled={busy}>
            {portalToken ? "Renew link" : "Create link"}
          </Button>
          {portalToken && (
            <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive hover:text-destructive" onClick={turnOff} disabled={busy}>
              Turn off link
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
