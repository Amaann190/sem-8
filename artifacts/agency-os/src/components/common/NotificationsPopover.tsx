import { getAuthToken } from "@/lib/auth-session";
import { useState, useEffect, useRef } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Bell, Check, Trash2, Calendar, CheckCheck, Clock, CheckSquare, FolderKanban, Megaphone, ExternalLink, Palmtree } from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { useAuth } from "@/App";
import { canOpenPath, isAdminPortalUser, notificationTarget } from "@/lib/route-registry";
import { apiFetch, errorFromResponse, errorMessage } from "@/lib/api-fetch";

interface NotificationItem {
  id: string;
  type: string;
  priority: string;
  title: string;
  message: string;
  referenceId?: string | null;
  referenceType?: string | null;
  actionUrl?: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export function NotificationsPopover() {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const allPath = isAdminPortalUser(user) ? "/notifications" : "/employee/notifications";
  // Newest item seen so far: only something created after it is news (deleting one must not re-announce an old one).
  const newestSeenRef = useRef("");

  const knownIdsRef = useRef<Set<string>>(new Set());
  const isInitialFetchRef = useRef<boolean>(true);

  const getActionLabel = (item: NotificationItem) => {
    const refType = (item.referenceType || item.type || "").toUpperCase();
    if (refType.includes("TASK")) return "View Task";
    if (refType.includes("PROJECT")) return "View Project";
    if (refType.includes("MEETING")) return "View Meeting";
    if (refType.includes("LEAVE")) return "View Leave";
    if (refType.includes("CONTENT")) return "View Content";
    return "View";
  };

  const handleNotificationClick = (item: NotificationItem) => {
    if (!item.isRead && !item.readAt) {
      markAsRead(item.id);
    }
    setOpen(false);

    const target = notificationTarget(item, user);
    if (!target) {
      setLocation(allPath);
    } else if (!canOpenPath(user, target)) {
      toast.info("You do not have access to that section. Ask an administrator to enable it.");
    } else {
      setLocation(target);
      if (target.includes("meetings")) window.dispatchEvent(new CustomEvent("agency_meetings_updated"));
    }
  };

  const fetchNotifications = async () => {
    // No session, nothing to poll.
    if (!getAuthToken()) return;

    try {
      const res = await apiFetch("/api/notifications?limit=25&withTotal=false");
      if (!res.ok) return;
      const data = await res.json();
      const newItems: NotificationItem[] = data.notifications || [];
      const newUnreadCount: number = data.unreadCount || 0;

      if (isInitialFetchRef.current) {
        // Track existing IDs so we don't spam popups on page mount
        const initialSet = new Set<string>();
        newItems.forEach((item) => initialSet.add(item.id));
        knownIdsRef.current = initialSet;
        isInitialFetchRef.current = false;
      } else {
        // Check for new unread notifications and trigger toast popups!
        newItems.forEach((item) => {
          const isUnread = !item.isRead && !item.readAt;
          if (!knownIdsRef.current.has(item.id)) {
            knownIdsRef.current.add(item.id);

            if (isUnread && item.createdAt > newestSeenRef.current) {
              const actionLabel = getActionLabel(item);
              toast(item.title, {
                description: item.message,
                duration: 6000,
                action: {
                  label: actionLabel,
                  onClick: () => handleNotificationClick(item),
                },
              });
            }
          }
        });
      }

      for (const item of newItems) {
        if (item.createdAt > newestSeenRef.current) newestSeenRef.current = item.createdAt;
      }
      setNotifications(newItems);
      setUnreadCount(newUnreadCount);

      // Broadcast update event so Notification Center (/notifications) stays in sync without page refresh!
      window.dispatchEvent(
        new CustomEvent("agency_notifications_updated", {
          detail: { notifications: newItems, unreadCount: newUnreadCount },
        })
      );
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    fetchNotifications();
    // One poller for the whole app, once a minute, and only while the tab is visible (Phase 6, 4.15).
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void fetchNotifications();
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchNotifications();
    };
    document.addEventListener("visibilitychange", onVisible);

    const handleRefreshEvent = () => fetchNotifications();
    window.addEventListener("agency_notifications_refresh", handleRefreshEvent);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("agency_notifications_refresh", handleRefreshEvent);
    };
  }, []);

  const markAsRead = async (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      const res = await apiFetch(`/api/notifications/${id}/read`, { method: "PATCH" });
      if (!res.ok) throw await errorFromResponse(res);
      fetchNotifications();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to update notification"));
    }
  };

  const markAllAsRead = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      const res = await apiFetch("/api/notifications/read-all", { method: "PATCH" });
      if (!res.ok) throw await errorFromResponse(res);
      toast.success("All notifications marked as read");
      fetchNotifications();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to mark all as read"));
    }
  };

  const deleteNotification = async (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      const res = await apiFetch(`/api/notifications/${id}`, { method: "DELETE" });
      if (!res.ok) throw await errorFromResponse(res);
      fetchNotifications();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to delete notification"));
    }
  };

  const getNotificationIcon = (item: NotificationItem) => {
    const t = (item.referenceType || item.type || "").toUpperCase();
    if (t.includes("TASK")) return <CheckSquare className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />;
    if (t.includes("PROJECT")) return <FolderKanban className="h-4 w-4 text-purple-600 dark:text-purple-400 shrink-0" />;
    if (t.includes("MEETING")) return <Calendar className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />;
    if (t.includes("LEAVE")) return <Palmtree className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />;
    if (t.includes("ANNOUNCEMENT")) return <Megaphone className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />;
    return <Clock className="h-4 w-4 text-primary shrink-0" />;
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
          className="relative size-10 md:size-9 rounded-lg"
        >
          <Bell className="h-4 w-4 text-foreground/80" />
          {unreadCount > 0 && (
            <span aria-hidden="true" className="absolute top-0.5 right-0.5 flex h-5 min-w-5 px-1 items-center justify-center rounded-full bg-primary text-xs font-bold leading-none text-primary-foreground motion-safe:animate-pulse">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1rem))] sm:w-96 p-0 shadow-xl border border-border">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/30">
          <div className="flex items-center gap-2">
            <h4 className="font-semibold text-sm">Notifications</h4>
            {unreadCount > 0 && (
              <Badge variant="secondary" className="text-xs bg-primary/10 text-primary">
                {unreadCount} new
              </Badge>
            )}
          </div>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={markAllAsRead}
              className="h-9 sm:h-7 text-xs text-muted-foreground hover:text-foreground gap-1"
            >
              <CheckCheck className="h-3.5 w-3.5" /> Mark all read
            </Button>
          )}
        </div>

        <div className="max-h-[360px] overflow-y-auto divide-y divide-border">
          {notifications.length === 0 ? (
            <div className="p-8 text-center text-muted-foreground space-y-1">
              <Bell className="h-8 w-8 mx-auto opacity-30" />
              <p className="text-xs font-medium">No notifications yet</p>
            </div>
          ) : (
            notifications.map((item) => {
              const isUnread = !item.isRead && !item.readAt;
              return (
                <div
                  key={item.id}
                  className={`p-3 text-xs transition-colors relative group flex items-start justify-between gap-2 ${
                    isUnread ? "bg-primary/5 dark:bg-primary/10" : "hover:bg-muted/40"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleNotificationClick(item)}
                    className="space-y-1 flex-1 min-w-0 text-left rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-1.5">
                      {getNotificationIcon(item)}
                      <span className="font-semibold text-foreground truncate">{item.title}</span>
                      {isUnread && (
                        <>
                          <span className="h-2 w-2 rounded-full bg-primary shrink-0 ml-auto" aria-hidden="true" />
                          <span className="sr-only">Unread</span>
                        </>
                      )}
                    </span>
                    <span className="block text-muted-foreground leading-relaxed break-words">{item.message}</span>
                    <span className="block text-xs text-muted-foreground">
                      {new Date(item.createdAt).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                    {isUnread && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-9 md:size-7 text-muted-foreground hover:text-primary"
                        onClick={(e) => markAsRead(item.id, e)}
                        aria-label={`Mark "${item.title}" as read`}
                        title="Mark read"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 md:size-7 text-muted-foreground hover:text-destructive"
                      onClick={(e) => deleteNotification(item.id, e)}
                      aria-label={`Delete "${item.title}"`}
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="p-2 border-t border-border bg-muted/20 text-center">
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-xs text-primary font-medium flex items-center justify-center gap-1 h-10 sm:h-8"
            onClick={() => {
              setOpen(false);
              setLocation(allPath);
            }}
          >
            <span>View All Notifications</span>
            <ExternalLink className="h-3 w-3" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
