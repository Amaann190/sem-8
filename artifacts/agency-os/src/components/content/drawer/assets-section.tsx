import { Label } from "@/components/ui/label";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Image, Link2, UploadCloud, Download, FileX } from "lucide-react";
import { errorMessage } from "@/lib/api-fetch";
import { triggerFileDownload, type PostDraft, type PostRecord } from "../content-constants";
import { creativeGate, editWithdrawsApproval } from "../post-moves";
import { useUploadFile } from "../use-content-api";
import type { DraftSetField } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  canManage: boolean;
  /** The post as stored; null while a new one is written. */
  post: PostRecord | null;
}

export function AssetsSection({ draft, setField, canManage, post }: Props) {
  const upload = useUploadFile();
  const gate = creativeGate(post);
  return (
  <div className="bg-card border border-border rounded-xl p-4 space-y-4">
    <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
      <Image className="h-3.5 w-3.5 text-primary" /> Content & Assets
    </h3>

    <div className="space-y-2">
      <Field
        className="space-y-2"
        hint={!gate.ok
          ? gate.reason
          : post && editWithdrawsApproval(post)
          ? "Changing the file, the caption or the client withdraws the approval and sends this post back to review."
          : undefined}
      >
        <div className="flex items-center justify-between">
          <Label className="text-xs font-semibold flex items-center gap-1.5">
            <Link2 className="h-3.5 w-3.5" /> Media File / Assets Link
          </Label>
          {gate.ok && <label className="cursor-pointer text-xs font-medium text-primary hover:underline flex items-center gap-1">
            <UploadCloud className="h-3.5 w-3.5" />
            {upload.isPending ? "Uploading…" : "Upload File"}
            <input
              type="file"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                // Allow picking the same file again after a failed upload.
                e.target.value = "";
                if (!file || upload.isPending) return;
                try {
                  const { url } = await upload.mutateAsync(file);
                  setField("assetsLink", url);
                  toast.success("File uploaded successfully");
                } catch (err) {
                  toast.error(errorMessage(err, "Failed to upload file"));
                }
              }}
            />
          </label>}
        </div>

        <Input aria-label="Asset link" placeholder="https://drive.google.com/… or /api/uploads/…" value={draft.assetsLink} onChange={(e) => setField("assetsLink", e.target.value)} disabled={!gate.ok} />
      </Field>

      {draft.assetsLink ? (
        <div className="flex items-center justify-between bg-muted/60 p-2.5 rounded-lg border border-border">
          <span className="text-xs font-mono text-muted-foreground truncate max-w-[200px]">{draft.assetsLink}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs gap-1.5 text-primary border-primary/30"
            onClick={() => triggerFileDownload(draft.assetsLink, draft.title || "media-file")}
          >
            <Download className="h-3.5 w-3.5" />
            Download File
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground italic bg-muted/30 p-2 rounded-lg border border-dashed border-border">
          <FileX className="h-3.5 w-3.5 text-muted-foreground" />
          No File Available — upload a media file or paste an asset link above
        </div>
      )}
    </div>

    <Field label="Caption / Copy Notes" labelClassName="text-xs font-semibold">
      <Textarea
        placeholder="Write your caption or content copy here…"
        rows={4}
        value={draft.caption}
        onChange={(e) => setField("caption", e.target.value)}
        disabled={!canManage}
        className={cn(!canManage && "bg-muted/50 cursor-not-allowed")}
      />
    </Field>
  </div>
  );
}
