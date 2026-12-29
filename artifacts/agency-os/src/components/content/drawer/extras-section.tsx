import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { RotateCcw, Settings2, Plus, X } from "lucide-react";
import { isNeedsRevision, type PostDraft, type PostRecord } from "../content-constants";
import { isApprovedPost, isLivePost } from "../post-moves";
import type { DraftSetField } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  /** The post as stored; null while a new one is written. */
  post: PostRecord | null;
}

/** Needs-revision flag and the free-form custom properties list. */
export function ExtrasSection({ draft, setField, canManage, post }: Props) {
  const isLive = isLivePost(post?.status);
  const isSettled = isLive || isApprovedPost(post?.status);
  // An older flag can still be taken off.
  const flagLocked = isSettled && !isNeedsRevision(post?.needsRevision) && !isNeedsRevision(draft.needsRevision);
  function addCustomProp() {
    setField("customProperties", [...draft.customProperties, { key: "", value: "" }]);
  }
  function updateCustomProp(i: number, field: "key" | "value", val: string) {
    setField("customProperties", draft.customProperties.map((p, idx) => (idx === i ? { ...p, [field]: val } : p)));
  }
  function removeCustomProp(i: number) {
    setField("customProperties", draft.customProperties.filter((_, idx) => idx !== i));
  }
  return (
    <>
    {/* Flag & Status Control */}
    <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between">
      <div className="flex items-center gap-2.5">
        <RotateCcw className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />
        <div>
          <p className="text-sm font-semibold">Needs Revision Flag</p>
          <p className="text-xs text-muted-foreground">Flag this post for pending revisions or team attention</p>
          {canManage && isSettled && (
            <p className="text-xs text-muted-foreground mt-1">
              {isLive
                ? "This post is already published, so it cannot be reopened."
                : "To reopen an approved post, move it back to a production stage or send a revision request."}
            </p>
          )}
        </div>
      </div>
      <Switch aria-label="Needs revision flag"
        disabled={!canManage || flagLocked}
        checked={isNeedsRevision(draft.needsRevision)}
        onCheckedChange={(v) => setField("needsRevision", v)}
      />
    </div>

    {/* Custom Properties */}
    <div className="bg-card border border-border rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
          <Settings2 className="h-3.5 w-3.5 text-primary" /> Custom Properties
        </Label>
        {canManage && <Button size="sm" variant="ghost" className="h-7 text-xs gap-1" onClick={addCustomProp}>
          <Plus className="h-3 w-3" /> Add Property
        </Button>}
      </div>
      {draft.customProperties.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No custom properties configured.</p>
      ) : (
        <div className="space-y-2">
          {draft.customProperties.map((prop, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input aria-label="Property name" disabled={!canManage} className="h-8 text-xs" placeholder="Property name" value={prop.key} onChange={(e) => updateCustomProp(i, "key", e.target.value)} />
              <Input aria-label="Value" disabled={!canManage} className="h-8 text-xs" placeholder="Value" value={prop.value} onChange={(e) => updateCustomProp(i, "value", e.target.value)} />
              {canManage && <button aria-label="Remove property" className="shrink-0 text-muted-foreground hover:text-destructive transition-colors p-1" onClick={() => removeCustomProp(i)}>
                <X className="h-4 w-4" />
              </button>}
            </div>
          ))}
        </div>
      )}
    </div>
    </>
  );
}
