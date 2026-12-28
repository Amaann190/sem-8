import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/App";
import { apiJson, errorMessage } from "@/lib/api-fetch";
import { invalidateContentQueries } from "../use-content-api";
import { MessageSquare, X } from "lucide-react";
import { formatDateSafe, type PostDraft } from "../content-constants";
import type { DraftSetField, UserOption } from "./types";

interface Props {
  /** Set when editing a saved post: comments are then stored at once, one at a time. */
  postId?: string;
  users?: UserOption[];
  canManage: boolean;
  draft: PostDraft;
  setField: DraftSetField;
  newComment: string;
  setNewComment: (val: string) => void;
}

export function CommentsSection({ postId, users, canManage, draft, setField, newComment, setNewComment }: Props) {
  const commentInputRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const base = `/api/content/${encodeURIComponent(postId ?? "")}/comments`;

  async function addComment() {
    const text = newComment.trim();
    if (!text || busy) return;
    if (!postId) {
      // New post: kept in the form and saved with it.
      setField("comments", [...draft.comments, { id: crypto.randomUUID(), comment: text, createdAt: new Date().toISOString() }]);
      setNewComment("");
      return;
    }
    setBusy(true);
    try {
      const res = await apiJson<{ comment: PostDraft["comments"][number] }>(`${base}/pin`, { method: "POST", body: { comment: text } });
      setField("comments", [...draft.comments, res.comment]);
      setNewComment("");
      invalidateContentQueries(qc);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to add comment"));
    } finally {
      setBusy(false);
    }
  }

  async function removeComment(id: string | undefined) {
    if (postId) {
      try {
        await apiJson(`${base}/${encodeURIComponent(id ?? "")}`, { method: "DELETE" });
      } catch (err) {
        toast.error(errorMessage(err, "Failed to remove comment"));
        return;
      }
      invalidateContentQueries(qc);
    }
    setField("comments", draft.comments.filter((c) => c.id !== id));
  }

  /** Comments arrive in two shapes: the form wrote `text`, the review and share pages write `comment`. */
  const authorOf = (c: PostDraft["comments"][number]) =>
    String(c.authorName || users?.find((u) => u.id === c.userId)?.name || (c.userId === null ? "Client" : ""));
  const canRemove = (c: PostDraft["comments"][number]) =>
    !postId || (Boolean(c.id) && c.userId !== null && (canManage || c.userId === user?.id));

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
                <p className="text-xs whitespace-pre-wrap">{c.comment ?? c.text}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  {[
                    authorOf(c),
                    typeof c.timestampSec === "number" ? `at ${Math.floor(c.timestampSec / 60)}:${String(Math.floor(c.timestampSec % 60)).padStart(2, "0")}` : "",
                    formatDateSafe(c.createdAt, "dd MMM, hh:mm a"),
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              {canRemove(c) && (
              <button aria-label="Remove comment"
                className="opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity mt-2 text-muted-foreground hover:text-destructive p-1"
                onClick={() => void removeComment(c.id)}
              >
                <X className="h-3.5 w-3.5" />
              </button>
              )}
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
        <Button size="sm" variant="outline" onClick={addComment} disabled={busy || !newComment.trim()} className="text-xs shrink-0">Add</Button>
      </div>
    </div>
  );
}
