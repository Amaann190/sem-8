import { useState } from "react";
import { Plus, RefreshCw, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api-fetch";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { useStudio } from "./studio-context";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface FastTrackRow {
  title: string;
  url: string;
  caption: string;
}

const EMPTY_ROW: FastTrackRow = { title: "", url: "", caption: "" };

/** Fast-track upload: finished deliverables go straight to the approval queue as In Review posts. */
export function FastTrackDialog({ open, onOpenChange }: Props) {
  const { clients, api, onRefresh } = useStudio();
  const [fastTrackClient, setFastTrackClient] = useState("");
  const [fastTrackPlatform, setFastTrackPlatform] = useState("INSTAGRAM");
  const [fastTrackFormat, setFastTrackFormat] = useState("REEL");
  const [fastTrackFiles, setFastTrackFiles] = useState<FastTrackRow[]>([{ ...EMPTY_ROW }]);
  const pending = api.fastTrackUpload.isPending;

  const updateRow = (idx: number, patch: Partial<FastTrackRow>) =>
    setFastTrackFiles((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));

  const submit = async () => {
    if (pending) return;
    if (!fastTrackClient) {
      toast.warning("Please select a client");
      return;
    }
    // Rows keep the number the user sees; a completely blank row is skipped.
    const rows = fastTrackFiles
      .map((f, idx) => ({ n: idx + 1, title: f.title.trim(), url: f.url.trim(), caption: f.caption.trim() }))
      .filter((f) => f.url || f.title);
    if (rows.length === 0) {
      toast.warning("Please enter at least one media link");
      return;
    }
    for (const row of rows) {
      if (!row.url) {
        toast.warning(`Post #${row.n} needs a media link`);
        return;
      }
      if (!safeHttpUrl(row.url)) {
        toast.warning(`Post #${row.n}: enter a valid http(s) media link`);
        return;
      }
    }
    const posts = rows.map((f) => ({
      title: f.title || "Ready Deliverable",
      clientId: fastTrackClient,
      platform: fastTrackPlatform,
      format: fastTrackFormat,
      assetsLink: f.url,
      mediaFiles: [f.url],
      caption: f.caption,
    }));

    try {
      await api.fastTrackUpload.mutateAsync(posts);
      toast.success(`Successfully uploaded ${posts.length} post(s) directly to approval!`);
      setFastTrackFiles([{ ...EMPTY_ROW }]);
      onOpenChange(false);
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Fast-track upload failed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-amber-700 dark:text-amber-400 fill-current" />
            Fast-Track Ready Upload → Direct to PC Approval
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <p className="text-xs text-muted-foreground">
            Bypass Ideation and Shoot stages. Upload 1 or multiple finished videos/carousels to send straight to the Admin PC Approval Queue.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-bold text-muted-foreground block mb-1">Client</label>
              <Select value={fastTrackClient} onValueChange={setFastTrackClient}>
                <SelectTrigger aria-label="Client" className="text-xs"><SelectValue placeholder="Select Client" /></SelectTrigger>
                <SelectContent>
                  {clients.map(c => <SelectItem key={c.id} value={c.id}>{c.companyName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-xs font-bold text-muted-foreground block mb-1">Platform</label>
              <Select value={fastTrackPlatform} onValueChange={setFastTrackPlatform}>
                <SelectTrigger aria-label="Platform" className="text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="INSTAGRAM">Instagram</SelectItem>
                  <SelectItem value="YOUTUBE">YouTube</SelectItem>
                  <SelectItem value="LINKEDIN">LinkedIn</SelectItem>
                  <SelectItem value="FACEBOOK">Facebook</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-xs font-bold text-muted-foreground block mb-1">Format</label>
              <Select value={fastTrackFormat} onValueChange={setFastTrackFormat}>
                <SelectTrigger aria-label="Format" className="text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="REEL">Reel / Short</SelectItem>
                  <SelectItem value="CAROUSEL">Multi-Slide Carousel</SelectItem>
                  <SelectItem value="POST">Single Image</SelectItem>
                  <SelectItem value="VIDEO">Long Video</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Drag & Drop Upload Items */}
          <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
            {fastTrackFiles.map((item, idx) => (
              <div key={idx} className="p-3 border rounded-xl bg-card space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-primary">Post #{idx + 1}</span>
                  {fastTrackFiles.length > 1 && (
                    <Button aria-label="Remove file"
                      size="icon"
                      variant="ghost"
                      onClick={() => setFastTrackFiles(prev => prev.filter((_, i) => i !== idx))}
                      className="h-6 w-6 text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <Input aria-label="Post title"
                  placeholder="Post Title (e.g. 5 Growth Hacks Reel)"
                  value={item.title}
                  onChange={(e) => updateRow(idx, { title: e.target.value })}
                  className="text-xs h-8"
                />
                <Input aria-label="Media URL or Google Drive Video Link"
                  placeholder="Media URL or Google Drive Video Link"
                  value={item.url}
                  onChange={(e) => updateRow(idx, { url: e.target.value })}
                  className="text-xs h-8"
                />
                <Textarea aria-label="Caption & hashtags"
                  placeholder="Caption & hashtags..."
                  value={item.caption}
                  onChange={(e) => updateRow(idx, { caption: e.target.value })}
                  className="text-xs h-14 resize-none"
                />
              </div>
            ))}
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => setFastTrackFiles((prev) => [...prev, { ...EMPTY_ROW }])}
            className="text-xs gap-1.5 w-full"
          >
            <Plus className="h-3.5 w-3.5" /> Add Another Deliverable to Batch
          </Button>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button
            onClick={submit}
            disabled={pending}
            className="bg-amber-700 hover:bg-amber-800 text-white font-bold"
          >
            {pending ? <RefreshCw className="h-4 w-4 mr-1.5 animate-spin" /> : <Zap className="h-4 w-4 mr-1.5 fill-current" />}
            Send Directly to Approval
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
