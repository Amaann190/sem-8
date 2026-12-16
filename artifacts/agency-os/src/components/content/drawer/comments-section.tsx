import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useRef } from "react";
import { MessageSquare, X } from "lucide-react";
import { formatDateSafe, type PostDraft } from "../content-constants";
import type { DraftSetField } from "./types";

interface Props {
  draft: PostDraft;
  setField: DraftSetField;
  newComment: string;
  setNewComment: (val: string) => void;
}

export function CommentsSection({ draft, setField, newComment, setNewComment }: Props) {
  const commentInputRef = useRef<HTMLInputElement>(null);

  function addComment() {
    if (!newComment.trim()) return;
    const comment = { id: crypto.randomUUID(), text: newComment.trim(), createdAt: new Date().toISOString() };
    setField("comments", [...draft.comments, comment]);
    setNewComment("");
  }

  function removeComment(id: string | undefined) {
    setField("comments", draft.comments.filter((c) => c.id !== id));
  }

  return (
    <div className="bg-card border border-border rounded-xl p-4 space-y-3">
      <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
        <MessageSquare className="h-3.5 w-3.5 text-primary" /> Team & Client Comments
      </Label>
      {draft.comments.length > 0 && (
        <div className="space-y-2">
          {draft.comments.map((c, idx) => (
            <div key={c.id ?? idx} className="flex items-start gap-2 group/comment">
              <div className="flex-1 bg-muted/60 rounded-lg px-3 py-2">
                <p className="text-xs whitespace-pre-wrap">{c.text}</p>
                <p className="text-xs text-muted-foreground mt-1">{formatDateSafe(c.createdAt, "dd MMM, hh:mm a")}</p>
              </div>
              <button aria-label="Remove comment"
                className="opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity mt-2 text-muted-foreground hover:text-destructive p-1"
                onClick={() => removeComment(c.id)}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <Input aria-label="Add a comment or internal note"
          ref={commentInputRef}
          placeholder="Add a comment or internal note…"
          value={newComment}
          onChange={(e) => setNewComment(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addComment(); } }}
          className="text-xs"
        />
        <Button size="sm" variant="outline" onClick={addComment} disabled={!newComment.trim()} className="text-xs shrink-0">Add</Button>
      </div>
    </div>
  );
}
