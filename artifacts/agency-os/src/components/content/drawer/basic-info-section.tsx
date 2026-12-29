import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FileText } from "lucide-react";
import { getStatusConfig, FORMAT_OPTIONS, PLATFORM_OPTIONS, type PostDraft, type PostRecord } from "../content-constants";
import { isLivePost, statusChoices } from "../post-moves";
import type { ClientOption, DraftSetField } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  clients: ClientOption[] | undefined;
  clientsLoading: boolean;
  /** The post as stored; null while a new one is written. */
  post: PostRecord | null;
}

export function BasicInfoSection({ draft, setField, canManage, clients, clientsLoading, post }: Props) {
  // Only the moves the server accepts from the stored status. Approving is done with the approval buttons.
  const allowed = statusChoices(post && { ...post, scheduledAt: draft.scheduledAt });
  const choices = allowed.includes(draft.status) ? allowed : [...allowed, draft.status];
  const clientLocked = isLivePost(post?.status);
  return (
  <div className="bg-card border border-border rounded-xl p-4 space-y-4">
    <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
      <FileText className="h-3.5 w-3.5 text-primary" /> Basic Information
    </h3>

    <div className="space-y-1.5">
      <Label className="text-xs font-semibold">Content Title / Name</Label>
      <Input aria-label="Content Title / Name"
        placeholder="Post title or content name…"
        value={draft.title}
        onChange={(e) => setField("title", e.target.value)}
        disabled={!canManage}
        className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}
      />
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Status</Label>
        <Select
          disabled={!canManage}
          value={draft.status}
          onValueChange={(v: string) => setField("status", v)}
        >
          <SelectTrigger aria-label="Status" className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {choices.map((k) => (
              <SelectItem key={k} value={k}>{getStatusConfig(k).label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Platform</Label>
        <Select
          disabled={!canManage}
          value={draft.platform}
          onValueChange={(v: string) => setField("platform", v)}
        >
          <SelectTrigger aria-label="Platform" className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {PLATFORM_OPTIONS.map((p) => (
              <SelectItem key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Format</Label>
        <Select
          disabled={!canManage}
          value={draft.format || "__none__"}
          onValueChange={(v: string) => setField("format", v === "__none__" ? "" : v)}
        >
          <SelectTrigger aria-label="Format" className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}><SelectValue placeholder="Select format" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">None</SelectItem>
            {FORMAT_OPTIONS.map((f) => (
              <SelectItem key={f} value={f}>{f.charAt(0) + f.slice(1).toLowerCase()}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">Client</Label>
        <Select
          disabled={!canManage || clientsLoading || clientLocked}
          value={draft.clientId || "__none__"}
          onValueChange={(v: string) => setField("clientId", v === "__none__" ? "" : v)}
        >
          <SelectTrigger aria-label="Client" disabled={!canManage || clientsLoading || clientLocked} className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}>
            <SelectValue placeholder={clientsLoading ? "Loading clients…" : "Select client"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">No client</SelectItem>
            {(clients ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
          </SelectContent>
        </Select>
        {canManage && clientLocked && (
          <p className="text-xs text-muted-foreground">This post is already published, so it stays with its client.</p>
        )}
        {!clientsLoading && !(clients ?? []).length && (
          <p className="text-xs text-muted-foreground">
            No clients are available to this account. Enable Clients access to assign a new client, or ask an administrator to add an existing client to Content.
          </p>
        )}
      </div>
    </div>
  </div>
  );
}
