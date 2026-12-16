import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Building2, Calendar, Download, FileX, RotateCcw, Trash2, User } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PLATFORM_ICON, getPostAttachmentUrl, getStatusConfig, triggerFileDownload, type PostRecord,
  formatDateSafe,
} from "../content-constants";
import { isRevisionPost } from "./filter-posts";
import type { UserOption } from "./types";

interface Props {
  posts: PostRecord[];
  users: UserOption[];
  activeClientId: string;
  activeClientName?: string;
  searchQuery: string;
  canManage: boolean;
  onOpen: (post: PostRecord) => void;
  onAssign: (postId: string, assigneeId: string) => void;
  onDelete: (post: PostRecord) => void;
}

export function ContentListView({
  posts: filteredPosts, users, activeClientId, activeClientName, searchQuery, canManage, onOpen, onAssign, onDelete,
}: Props) {
  return (
    <div className="space-y-2">
      {filteredPosts.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <Calendar className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p className="font-medium">{searchQuery ? "No matching posts" : "No posts this month"}</p>
          <p className="text-sm mt-1">
            {searchQuery
              ? `No posts match "${searchQuery}"`
              : activeClientId
                ? `No content for ${activeClientName} yet — click "Add Post" to get started`
                : `Click "Add Post" or a calendar date to get started`}
          </p>
        </div>
      ) : (
        filteredPosts.map((post) => {
          const sc = getStatusConfig(post.status);
          const fileUrl = getPostAttachmentUrl(post);
          return (
            <div
              key={post.id}
              className="flex items-start justify-between gap-3 bg-card border border-border rounded-xl p-4 cursor-pointer hover:border-primary/40 transition-colors"
              onClick={() => onOpen(post)}
            >
              <div className="flex items-start gap-3 flex-1 min-w-0">
                <div className="mt-0.5 shrink-0">{PLATFORM_ICON[post.platform ?? "INSTAGRAM"]}</div>
                <div className="flex-1 min-w-0">
                  {post.title && <p className="text-sm font-semibold truncate">{post.title}</p>}
                  <div className="flex items-center gap-2 flex-wrap mt-0.5">
                    <Badge variant="outline" className="text-xs">{post.contentType}</Badge>
                    <Badge variant="secondary" className={cn("text-xs", sc.className)}>{sc.label}</Badge>
                    {post.scheduledAt && (
                      <span className="text-xs text-muted-foreground">
                        {formatDateSafe(post.scheduledAt, "dd MMM, EEE")}
                      </span>
                    )}
                    {!activeClientId && post.clientName && (
                      <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{post.clientName}</span>
                    )}
                    {isRevisionPost(post) && (
                      <Badge className="text-xs bg-amber-700 text-white font-semibold border-amber-600 shadow-2xs">
                        <RotateCcw className="h-3 w-3 mr-1" />Client Revision Requested
                      </Badge>
                    )}
                    {(post.format === "CLIENT_IDEA" || post.status === "IDEA") && (
                      <Badge variant="outline" className="text-xs text-purple-700 bg-purple-50 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 font-medium">
                        <Building2 className="h-3 w-3 mr-1" />Client Idea
                      </Badge>
                    )}
                  </div>
                  {post.caption && <p className="text-sm text-muted-foreground mt-1 line-clamp-1">{post.caption}</p>}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                {/* Fast Assign Task to Assignee */}
                {canManage ? (
                  <div className="flex items-center gap-1">
                    <Select
                      value={post.assigneeId || "none"}
                      onValueChange={(val) => onAssign(post.id, val)}
                    >
                      <SelectTrigger aria-label="Assign task" className="h-7 text-xs px-2.5 bg-muted/50 border border-primary/20 hover:border-primary rounded-lg font-medium gap-1 min-w-[130px]">
                        <User className="h-3 w-3 text-primary shrink-0" />
                        <SelectValue placeholder="Assign task…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">-- Unassigned --</SelectItem>
                        {(users ?? []).map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {u.name} ({u.systemRole || u.role || "Team"})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/40 px-2.5 py-1 rounded-lg border border-border/50">
                    <User className="h-3 w-3 text-muted-foreground shrink-0" />
                    <span className="font-medium text-foreground">
                      {(users ?? []).find((u) => u.id === post.assigneeId)?.name || "Unassigned"}
                    </span>
                  </div>
                )}

                {fileUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1.5 border-primary/30 text-primary hover:bg-primary/10"
                    onClick={() => triggerFileDownload(fileUrl, post.title || "content-media")}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground flex items-center gap-1 italic">
                    <FileX className="h-3 w-3" />
                    No File
                  </span>
                )}
                <Button aria-label="Delete post"
                  size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive"
                  onClick={() => onDelete(post)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
