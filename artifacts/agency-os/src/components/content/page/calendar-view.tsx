import { format, getDaysInMonth, startOfMonth, getDay } from "date-fns";
import { AlertTriangle, CheckCircle2, Download, Plus, UserPlus } from "lucide-react";
import { isMediaImage } from "@/components/ui/media-lightbox";
import { cn } from "@/lib/utils";
import {
  DAYS, PLATFORM_ICON, getPostAttachmentUrl, triggerFileDownload, type PostRecord,
} from "../content-constants";
import { isRevisionPost } from "./filter-posts";
import { postDisplayLabel, type ClientChoice, type LightboxState, type UserOption } from "./types";
import { clickable } from "@/lib/a11y";

interface Props {
  currentMonth: Date;
  postsByDay: Record<string, PostRecord[]>;
  users: UserOption[];
  clients: ClientChoice[];
  activeClientId: string;
  canManage: boolean;
  onOpenDay: (dateStr: string) => void;
  onCreateOn: (dateStr: string) => void;
  onOpen: (post: PostRecord) => void;
  onAssign: (postId: string, assigneeId: string) => void;
  onPreview: (state: LightboxState) => void;
}

export function ContentCalendarView({
  currentMonth, postsByDay, users, clients, activeClientId, canManage, onOpenDay, onCreateOn, onOpen, onAssign, onPreview,
}: Props) {
  const daysInMonth = getDaysInMonth(currentMonth);
  const firstDayOfWeek = getDay(startOfMonth(currentMonth));
  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <div className="grid grid-cols-7 border-b border-border bg-muted/50">
        {DAYS.map((d) => (
          <div key={d} className="py-2 text-center text-xs font-semibold text-muted-foreground">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: firstDayOfWeek }).map((_, i) => (
          <div key={`empty-${i}`} className="min-h-28 border-b border-r border-border bg-muted/10" />
        ))}
        {Array.from({ length: daysInMonth }).map((_, i) => {
          const day = i + 1;
          const dateStr = format(new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day), "yyyy-MM-dd");
          const dayPosts = postsByDay[dateStr] ?? [];
          const hasPosts = dayPosts.length > 0;
          return (
            <div
              key={day}
              className={cn(
                "min-h-28 border-b border-r border-border p-1.5 cursor-pointer transition-colors group relative flex flex-col justify-between",
                hasPosts ? "hover:bg-primary/5" : "hover:bg-muted/30"
              )}
              {...clickable(() => {
                if (hasPosts) {
                  onOpenDay(dateStr);
                } else if (canManage) {
                  onCreateOn(dateStr);
                }
              })}
              title={hasPosts ? `Click date to view all ${dayPosts.length} posts for this day` : canManage ? "Click to schedule post" : ""}
            >
              <div>
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (hasPosts) {
                          onOpenDay(dateStr);
                        } else if (canManage) {
                          onCreateOn(dateStr);
                        }
                      }}
                      className={cn(
                        "text-xs font-bold px-1 py-0.5 rounded hover:bg-primary/20 hover:text-primary transition-colors cursor-pointer",
                        hasPosts ? "text-foreground font-extrabold" : "text-muted-foreground"
                      )}
                      title={hasPosts ? `View all ${dayPosts.length} posts for ${dateStr}` : canManage ? "Schedule new post" : ""}
                    >
                      {day}
                    </button>
                    {hasPosts && (
                      <button
                        type="button"
                        title={`View all ${dayPosts.length} posts for this day`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDay(dateStr);
                        }}
                        className="text-xs px-1.5 py-0 rounded-full font-bold bg-primary/15 hover:bg-primary text-primary hover:text-primary-foreground transition-colors cursor-pointer shadow-2xs"
                      >
                        {dayPosts.length}
                      </button>
                    )}
                  </div>
                  {canManage && (
                    <button aria-label="Schedule new post for this day"
                      type="button"
                      title="Schedule new post for this day"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCreateOn(dateStr);
                      }}
                      className="h-4 w-4 rounded flex items-center justify-center hover:bg-primary/20 text-muted-foreground hover:text-primary opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <div className="space-y-0.5">
                  {dayPosts.slice(0, 3).map((p) => {
                    const isRevision = isRevisionPost(p);
                    const isPublished = p.status === "PUBLISHED" || p.status === "POSTED" || p.status === "COMPLETED";
                    const isApprovedOrScheduled = p.status === "ADMIN_APPROVED" || p.status === "SCHEDULED";
                    const pFileUrl = getPostAttachmentUrl(p);
          const label = postDisplayLabel(
            p.title ?? p.caption?.slice(0, 20) ?? p.contentType ?? "",
            p.clientName || clients.find((c) => c.id === p.clientId)?.companyName,
            Boolean(activeClientId),
          );
                    const postAssigneeId = p.assigneeId;
                    const assignedUser = users.find((u) => u.id === postAssigneeId);
                    const assigneeInitials = assignedUser?.name
                      ? assignedUser.name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase()
                      : "";
                    return (
                      <div
                        key={p.id}
                        className={cn(
                          "h-6 flex items-center gap-1.5 text-xs rounded-md px-1.5 py-0 truncate cursor-pointer transition-colors border group/item",
                          isRevision
                            ? "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-200 font-semibold"
                            : isPublished
                            ? "bg-emerald-500/15 text-emerald-900 dark:text-emerald-200 border-emerald-500/35 hover:bg-emerald-500/25 font-medium"
                            : isApprovedOrScheduled
                            ? "bg-sky-500/12 text-sky-900 dark:text-sky-200 border-sky-500/30 hover:bg-sky-500/20"
                            : "bg-primary/10 border-primary/20 hover:bg-primary/20"
                        )}
                        {...clickable((e) => { e.stopPropagation(); onOpen(p); })}
                      >
                        {isRevision ? (
                          <AlertTriangle className="h-3 w-3 text-amber-700 dark:text-amber-400 shrink-0" />
                        ) : isPublished ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                        ) : (
                          PLATFORM_ICON[p.platform ?? "INSTAGRAM"]
                        )}
                        {pFileUrl && isMediaImage(pFileUrl) && (
                          <img
                            src={pFileUrl}
                            alt="thumb"
                            className="h-3.5 w-3.5 rounded object-cover border border-primary/40 shrink-0 hover:scale-125 transition-transform shadow-2xs"
                            loading="lazy"
                            title="Click to view artwork"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreview({
                                open: true,
                                items: [{ url: pFileUrl, title: p.title || p.caption || "Post Media", filename: p.title || "artwork" }],
                                title: p.title || "Content Artwork",
                                subtitle: `${p.platform || "Instagram"} • ${p.contentType || "Post"}`,
                                post: p,
                              });
                            }}
                          />
                        )}
                        <span
                          className="truncate flex-1 min-w-0 font-medium leading-none"
                          title={label}
                        >
                          {label}
                        </span>

                        {/* Assignee Indicator: Only managers/admins can reassign */}
                        <div onClick={(e) => e.stopPropagation()} className="shrink-0 relative flex items-center">
                          {canManage ? (
                            assignedUser ? (
                              <div
                                title={`Assigned to: ${assignedUser.name} (Click to reassign)`}
                                className="h-4 min-w-4 px-1 rounded-full bg-primary/20 hover:bg-primary/30 text-primary font-bold text-xs flex items-center justify-center shrink-0 border border-primary/30 relative cursor-pointer"
                              >
                                <span>{assigneeInitials}</span>
                                <select aria-label="Change assignee"
                                  value={p.assigneeId || "none"}
                                  onChange={(e) => onAssign(p.id, e.target.value)}
                                  className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                                  title={`Assigned to: ${assignedUser.name} (Click to reassign)`}
                                >
                                  <option value="none">-- Unassigned --</option>
                                  {users.map((u) => (
                                    <option key={u.id} value={u.id}>
                                      {u.name} ({u.systemRole || u.role || "Team"})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <div
                                title="Click to assign team member"
                                className="h-4 w-4 rounded-full bg-muted/70 hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 relative cursor-pointer transition-opacity"
                              >
                                <UserPlus className="h-2.5 w-2.5" />
                                <select aria-label="Assign post"
                                  value="none"
                                  onChange={(e) => onAssign(p.id, e.target.value)}
                                  className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                                  title="Assign team member"
                                >
                                  <option value="none">-- Assign team member --</option>
                                  {users.map((u) => (
                                    <option key={u.id} value={u.id}>
                                      {u.name} ({u.systemRole || u.role || "Team"})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )
                          ) : (
                            assignedUser ? (
                              <div
                                title={`Assigned to: ${assignedUser.name}`}
                                className="h-4 min-w-4 px-1 rounded-full bg-primary/20 text-primary font-bold text-xs flex items-center justify-center shrink-0 border border-primary/30 pointer-events-none select-none"
                              >
                                <span>{assigneeInitials}</span>
                              </div>
                            ) : null
                          )}
                        </div>

                        {pFileUrl && (
                          <button aria-label="Download deliverable file"
                            type="button"
                            title="Download deliverable file"
                            className="h-4 w-4 rounded flex items-center justify-center text-primary/80 hover:text-primary hover:bg-primary/20 transition-colors shrink-0"
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerFileDownload(pFileUrl, p.title || "content-media");
                            }}
                          >
                            <Download className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {dayPosts.length > 3 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenDay(dateStr);
                      }}
                      className="w-full text-left flex items-center justify-between text-xs font-bold text-primary hover:text-primary-foreground hover:bg-primary bg-primary/15 border border-primary/30 px-2 py-1 rounded-md transition-all cursor-pointer group/more shadow-2xs mt-1"
                      title={`Click to view all ${dayPosts.length} posts for this day`}
                    >
                      <span>+{dayPosts.length - 3} more</span>
                      <span className="text-xs font-bold underline group-hover/more:text-primary-foreground">
                        View all ({dayPosts.length})
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
