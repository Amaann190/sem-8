import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { AlertTriangle, Building2, Calendar, Check, CheckCircle2, Download, Plus, User } from "lucide-react";
import { isMediaImage } from "@/components/ui/media-lightbox";
import { cn } from "@/lib/utils";
import {
  PLATFORM_ICON, getPostAttachmentUrl, getPostDateKey, getStatusConfig, triggerFileDownload, type PostRecord,
} from "../content-constants";
import { publishGate } from "../post-moves";
import { isRevisionPost } from "./filter-posts";
import { postDisplayLabel, type ClientChoice, type LightboxState, type UserOption } from "./types";
import { clickable } from "@/lib/a11y";

const isDonePost = (status: string | null | undefined) =>
  status === "PUBLISHED" || status === "POSTED" || status === "COMPLETED";

interface Props {
  /** `YYYY-MM-DD` of the open day, or null when closed. */
  date: string | null;
  posts: PostRecord[];
  users: UserOption[];
  clients: ClientChoice[];
  activeClientId: string;
  currentUserId?: string;
  canManage: boolean;
  onClose: () => void;
  onOpen: (post: PostRecord) => void;
  onCreateOn: (dateStr: string) => void;
  onAssign: (postId: string, assigneeId: string) => void;
  onAssignPublisher: (postId: string, publisherId: string) => void;
  onMarkDone: (postId: string) => void;
  onPreview: (state: LightboxState) => void;
}

export function DayPostsDialog({
  date, posts, users, clients, activeClientId, currentUserId, canManage,
  onClose, onOpen, onCreateOn, onAssign, onAssignPublisher, onMarkDone, onPreview,
}: Props) {
  const selectedDayPosts = date
    ? posts
      .filter((p) => getPostDateKey(p.scheduledAt) === date)
      .slice()
      .sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""))
    : [];
  const formattedDate = date ? format(new Date(date + "T00:00:00"), "EEEE, dd MMMM yyyy") : "";
  return (
<Dialog open={!!date} onOpenChange={(open) => !open && onClose()}>
  <DialogContent className="sm:max-w-2xl max-h-[85dvh] overflow-y-auto">
    <DialogHeader>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Calendar className="h-5 w-5 text-primary shrink-0" />
          <DialogTitle className="text-base font-bold">
            {formattedDate}
          </DialogTitle>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant="secondary" className="text-xs px-2.5 py-0.5 font-semibold bg-primary/10 text-primary border border-primary/20">
            {selectedDayPosts.length} {selectedDayPosts.length === 1 ? "Post" : "Posts"}
          </Badge>
          {selectedDayPosts.length > 0 && (
            <Badge variant="outline" className="text-xs px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10">
              {selectedDayPosts.filter((p) => isDonePost(p.status)).length} Posted ✓
            </Badge>
          )}
        </div>
      </div>
      <DialogDescription className="text-xs text-muted-foreground mt-0.5">
        Review all posts scheduled for this day. Click any post to edit copy, assets, reassign, or update status.
      </DialogDescription>
    </DialogHeader>

    {/* Posts List */}
    <div className="space-y-2.5 my-2">
      {selectedDayPosts.length === 0 ? (
        <div className="p-8 text-center text-muted-foreground border border-dashed rounded-xl">
          <Calendar className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p className="text-sm font-medium">No posts scheduled for this day</p>
          <p className="text-xs text-muted-foreground mt-0.5">Click below to schedule a new post.</p>
        </div>
      ) : (
        selectedDayPosts.map((post) => {
          const isRevision = isRevisionPost(post);
          const pFileUrl = getPostAttachmentUrl(post);
          const postAssigneeId = post.assigneeId;
          const assignedUser = users.find((u) => u.id === postAssigneeId);
          const postClient = clients.find((c) => c.id === post.clientId);
          const statusCfg = getStatusConfig(post.status);

          return (
            <div
              key={post.id}
              {...clickable(() => {
                onClose();
                onOpen(post);
              })}
              className={cn(
                "p-3 rounded-xl border transition-all cursor-pointer hover:shadow-sm group flex flex-col sm:flex-row sm:items-center justify-between gap-3",
                isRevision
                  ? "bg-amber-50/70 border-amber-300 dark:bg-amber-950/30 dark:border-amber-800"
                  : "bg-card border-border/80 hover:border-primary/50"
              )}
            >
              {/* Left: Artwork Thumbnail / Platform Icon + Title + Client + Caption preview */}
              <div className="flex items-start gap-3 min-w-0 flex-1">
                {pFileUrl && isMediaImage(pFileUrl) ? (
                  <div
                    className="h-12 w-12 rounded-lg overflow-hidden border border-border/70 shrink-0 bg-muted/40 cursor-pointer hover:border-primary transition-all group/item-thumb shadow-2xs"
                    {...clickable((e) => {
                      e.stopPropagation();
                      onPreview({
                        open: true,
                        items: [{ url: pFileUrl, title: post.title || post.caption || "Post Media", filename: post.title || "artwork" }],
                        title: post.title || "Content Artwork",
                        subtitle: `${postClient?.companyName || ""} • ${post.platform || "Instagram"}`,
                        post,
                      });
                    })}
                    title="Click to inspect artwork"
                  >
                    <img src={pFileUrl} alt="Artwork" className="w-full h-full object-cover group-hover/item-thumb:scale-105 transition-transform" />
                  </div>
                ) : (
                  <div className="p-2 rounded-lg bg-primary/10 border border-primary/20 shrink-0 text-primary mt-0.5">
                    {isRevision ? (
                      <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400" />
                    ) : (
                      PLATFORM_ICON[post.platform ?? "INSTAGRAM"]
                    )}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className="font-semibold text-sm text-foreground group-hover:text-primary transition-colors truncate">
                      {postDisplayLabel(post.title || post.caption?.slice(0, 40) || "Untitled Post", post.clientName || postClient?.companyName, Boolean(activeClientId))}
                    </span>
                    <Badge variant="outline" className="text-xs capitalize px-1.5 py-0">
                      {post.contentType || "Post"}
                    </Badge>
                    {isRevision ? (
                      <Badge className="text-xs bg-amber-700 hover:bg-amber-800 text-white font-semibold">
                        Needs Changes
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className={cn("text-xs capitalize px-1.5 py-0 font-medium", statusCfg.className)}>
                        {statusCfg.label}
                      </Badge>
                    )}
                  </div>

                  {/* Client & Caption snippet */}
                  <div className="flex items-center gap-2 text-xs text-muted-foreground truncate">
                    {postClient && (
                      <span className="font-medium text-foreground/80 flex items-center gap-1 shrink-0">
                        <Building2 className="h-3 w-3 text-muted-foreground" />
                        {postClient.companyName}
                      </span>
                    )}
                    {post.caption && (
                      <span className="truncate italic text-xs opacity-80">
                        "{post.caption.slice(0, 60)}{post.caption.length > 60 ? "…" : ""}"
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Publisher/Assignee Select + Done/Posted + Download + Open button */}
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center" onClick={(e) => e.stopPropagation()}>
                {(() => {
                  const isAllClientsView = !activeClientId;
                  const selectedUserId = isAllClientsView
                    ? (post.publisherId || "none")
                    : (post.assigneeId || "none");
                  const mayMarkDone = canManage || (Boolean(post.publisherId) && post.publisherId === currentUserId);
                  const doneGate = publishGate(post);
                  const isDone = isDonePost(post.status);

                  return (
                    <>
                      {canManage ? (
                        <Select
                          value={selectedUserId}
                          onValueChange={(val) =>
                            isAllClientsView
                              ? onAssignPublisher(post.id, val)
                              : onAssign(post.id, val)
                          }
                        >
                          <SelectTrigger aria-label="Assignee" className="h-8 text-xs w-[155px] bg-background/80">
                            <User className="h-3 w-3 mr-1 text-muted-foreground" />
                            <SelectValue placeholder={isAllClientsView ? "Assign Publisher" : "Assignee"} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">
                              {isAllClientsView ? "-- No Publisher --" : "-- Unassigned --"}
                            </SelectItem>
                            {users.map((u) => (
                              <SelectItem key={u.id} value={u.id}>
                                {u.name} ({u.systemRole || u.role || "Team"})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/40 px-2.5 py-1.5 rounded-lg border border-border/50">
                          <User className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="font-medium text-foreground">
                            {users.find((u) => u.id === selectedUserId)?.name ||
                              (isAllClientsView ? "No Publisher" : "Unassigned")}
                          </span>
                        </div>
                      )}

                      {isDone ? (
                        <Badge className="h-8 px-2.5 text-xs bg-emerald-700 text-white font-semibold gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Done
                        </Badge>
                      ) : (
                        mayMarkDone && (
                          <Button
                            type="button"
                            disabled={!doneGate.ok}
                            size="sm"
                            className="h-8 px-2.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white gap-1"
                            onClick={() => onMarkDone(post.id)}
                            title="Mark as Posted / Done at client"
                          >
                            <Check className="h-3.5 w-3.5" /> Done
                          </Button>
                        )
                      )}
                      {!isDone && mayMarkDone && !doneGate.ok && (
                        <p className="text-xs text-muted-foreground max-w-[180px]">{doneGate.reason}</p>
                      )}
                    </>
                  );
                })()}

                {/* Download attachment */}
                {pFileUrl && (
                  <Button aria-label="Download attached file"
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2 text-xs gap-1 text-primary hover:bg-primary/10 border-primary/30"
                    title="Download attached file"
                    onClick={() => triggerFileDownload(pFileUrl, post.title || "content-media")}
                  >
                    <Download className="h-3.5 w-3.5" />
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-8 text-xs font-medium"
                  onClick={() => {
                    onClose();
                    onOpen(post);
                  }}
                >
                  {canManage ? "View & Edit" : "View Post"}
                </Button>
              </div>
            </div>
          );
        })
      )}
    </div>

    <DialogFooter className="pt-3 border-t border-border flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => onClose()}
      >
        Close
      </Button>
      {canManage && (
        <Button
          type="button"
          className="gap-1.5"
          onClick={() => {
            const current = date;
            onClose();
            if (current) onCreateOn(current);
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          Schedule New Post for this Day
        </Button>
      )}
    </DialogFooter>
  </DialogContent>
</Dialog>
  );
}
