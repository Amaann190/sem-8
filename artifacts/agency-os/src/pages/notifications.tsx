import { useConfirm } from "@/components/common/confirm-dialog";
import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { 
  Bell, Check, Trash2, Calendar, CheckCheck, Clock, CheckSquare, 
  FolderKanban, Megaphone, Search, Filter, RefreshCw, Palmtree, Send, AlertTriangle, CheckCircle2
} from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { canManageModule } from "@/lib/permissions";
import { useAuth } from "@/App";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJson, errorMessage } from "@/lib/api-fetch";

interface NotificationItem {
  id: string;
  type: string;
  priority: string;
  title: string;
  message: string;
  referenceId?: string | null;
  referenceType?: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

interface NotificationsResponse {
  notifications?: NotificationItem[];
  unreadCount?: number;
}

export default function NotificationsPage() {
  const confirmAction = useConfirm();
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  // The search text is applied on submit, so typing does not refetch on every key.
  const [appliedSearch, setAppliedSearch] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<string>("ALL");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Announcement Dialog state
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [announcementTitle, setAnnouncementTitle] = useState("");
  const [announcementMessage, setAnnouncementMessage] = useState("");
  const [announcementPriority, setAnnouncementPriority] = useState("HIGH");
  const [announcementRole, setAnnouncementRole] = useState("ALL");
  const [sendingAnnouncement, setSendingAnnouncement] = useState(false);

  const [, setLocation] = useLocation();
  const { user: currentUser } = useAuth();
  const canBroadcastAnnouncement = canManageModule(currentUser, "team");

  const feedKey = ["notifications", { type: activeTab, priority: priorityFilter, unreadOnly, search: appliedSearch }] as const;
  const feed = useQuery<NotificationsResponse>({
    queryKey: feedKey,
    // No poll of its own: the bell in the top bar polls once a minute and shares its list with this page.
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (activeTab !== "ALL") params.append("type", activeTab);
      if (priorityFilter !== "ALL") params.append("priority", priorityFilter);
      if (unreadOnly) params.append("isRead", "false");
      if (appliedSearch) params.append("search", appliedSearch);
      params.append("limit", "100");
      return apiJson<NotificationsResponse>(`/api/notifications?${params.toString()}`, { signal });
    },
  });
  const notifications = feed.data?.notifications ?? [];
  const unreadCount = feed.data?.unreadCount ?? 0;
  const loading = feed.isLoading;
  const isUnfiltered = activeTab === "ALL" && priorityFilter === "ALL" && !unreadOnly && !appliedSearch;

  // The bell popover broadcasts its own fresh list; reuse it when this page shows the unfiltered feed.
  useEffect(() => {
    const handleUpdatedEvent = (e: Event) => {
      const detail = (e as CustomEvent<NotificationsResponse | undefined>).detail;
      if (detail?.notifications && isUnfiltered) {
        qc.setQueryData(feedKey, { notifications: detail.notifications, unreadCount: detail.unreadCount ?? 0 });
      } else {
        void qc.invalidateQueries({ queryKey: ["notifications"] });
      }
    };
    window.addEventListener("agency_notifications_updated", handleUpdatedEvent);
    return () => window.removeEventListener("agency_notifications_updated", handleUpdatedEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUnfiltered, activeTab, priorityFilter, unreadOnly, appliedSearch]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["notifications"] });
    window.dispatchEvent(new CustomEvent("agency_notifications_refresh"));
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchQuery.trim());
  };

  const markAsRead = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await apiJson(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "PATCH" });
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to mark notification as read"));
    } finally {
      setBusyId(null);
    }
  };

  const markAllAsRead = async () => {
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      await apiJson("/api/notifications/read-all", { method: "PATCH" });
      toast.success("All notifications marked as read");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to mark all as read"));
    } finally {
      setBulkBusy(false);
    }
  };

  const deleteNotification = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await apiJson(`/api/notifications/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast.success("Notification deleted");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to delete notification"));
    } finally {
      setBusyId(null);
    }
  };

  const clearAllNotifications = async () => {
    if (bulkBusy) return;
    if (!(await confirmAction({ title: "Clear all notifications?", description: "All of your notifications will be deleted.", confirmLabel: "Clear all" }))) return;
    setBulkBusy(true);
    try {
      await apiJson("/api/notifications/clear-all", { method: "DELETE" });
      toast.success("All notifications cleared");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to clear notifications"));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSendAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingAnnouncement) return;
    if (!announcementTitle.trim() || !announcementMessage.trim()) {
      toast.error("Please fill in title and message");
      return;
    }

    setSendingAnnouncement(true);
    try {
      await apiJson("/api/notifications/announcement", {
        method: "POST",
        body: {
          title: announcementTitle.trim(),
          message: announcementMessage.trim(),
          priority: announcementPriority,
          targetRole: announcementRole === "ALL" ? null : announcementRole,
        },
      });

      toast.success("Announcement broadcasted successfully");
      setAnnouncementOpen(false);
      setAnnouncementTitle("");
      setAnnouncementMessage("");
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to broadcast announcement"));
    } finally {
      setSendingAnnouncement(false);
    }
  };

  const getNotificationIcon = (type: string) => {
    const t = type.toUpperCase();
    if (t.includes("TASK")) return <CheckSquare className="h-5 w-5 text-emerald-700 dark:text-emerald-400 shrink-0" />;
    if (t.includes("PROJECT")) return <FolderKanban className="h-5 w-5 text-purple-600 dark:text-purple-400 shrink-0" />;
    if (t.includes("MEETING")) return <Calendar className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />;
    if (t.includes("LEAVE")) return <Palmtree className="h-5 w-5 text-amber-700 dark:text-amber-400 shrink-0" />;
    if (t.includes("ANNOUNCEMENT")) return <Megaphone className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0" />;
    return <Clock className="h-5 w-5 text-primary shrink-0" />;
  };

  const getPriorityBadge = (priority: string) => {
    const p = (priority || "LOW").toUpperCase();
    if (p === "URGENT") return <Badge variant="destructive" className="text-xs uppercase">Urgent</Badge>;
    if (p === "HIGH") return <Badge className="bg-amber-700 hover:bg-amber-800 text-white text-xs uppercase">High</Badge>;
    if (p === "MEDIUM") return <Badge variant="secondary" className="text-xs uppercase">Medium</Badge>;
    return <Badge variant="outline" className="text-xs uppercase text-muted-foreground">Low</Badge>;
  };

  const handleItemNavigate = (item: NotificationItem) => {
    if (!item.isRead) markAsRead(item.id);
    const refType = (item.referenceType || item.type || "").toUpperCase();
    if (refType.includes("TASK")) setLocation(item.referenceId ? `/tasks?id=${item.referenceId}` : "/tasks");
    else if (refType.includes("PROJECT")) setLocation(item.referenceId ? `/projects/${item.referenceId}` : "/projects");
    else if (refType.includes("MEETING")) {
      setLocation(item.referenceId ? `/meetings?id=${item.referenceId}` : "/meetings");
      window.dispatchEvent(new CustomEvent("agency_meetings_updated"));
    }
    else if (refType.includes("LEAVE")) setLocation(item.referenceId ? `/leaves?id=${item.referenceId}` : "/leaves");
    else if (refType.includes("CONTENT")) setLocation(item.referenceId ? `/content?postId=${item.referenceId}` : "/content");
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto p-4 md:p-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b pb-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight">Notification Center</h1>
            {unreadCount > 0 && (
              <Badge className="bg-primary text-primary-foreground font-bold px-2.5 py-0.5 text-xs rounded-full">
                {unreadCount} Unread
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            Stay updated with task assignments, project milestones, meeting schedules, and system announcements.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={refresh} className="gap-1.5 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${feed.isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>

          {unreadCount > 0 && (
            <Button variant="outline" size="sm" onClick={markAllAsRead} disabled={bulkBusy} className="gap-1.5 text-xs">
              <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
            </Button>
          )}

          {notifications.length > 0 && (
            <Button variant="outline" size="sm" onClick={clearAllNotifications} disabled={bulkBusy} className="gap-1.5 text-xs text-destructive hover:bg-destructive/10">
              <Trash2 className="h-3.5 w-3.5" /> Clear All
            </Button>
          )}

          {canBroadcastAnnouncement && (
            <Dialog open={announcementOpen} onOpenChange={setAnnouncementOpen}>
              <DialogTrigger
                render={
                  <Button size="sm" className="gap-1.5 text-xs bg-primary text-primary-foreground">
                    <Megaphone className="h-3.5 w-3.5" /> Broadcast Announcement
                  </Button>
                }
              />
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Megaphone className="h-5 w-5 text-rose-600 dark:text-rose-400" /> Broadcast System Announcement
                  </DialogTitle>
                </DialogHeader>
                <form onSubmit={handleSendAnnouncement} className="space-y-4 py-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold">Title *</label>
                    <Input aria-label="Title"
                      placeholder="e.g. Q3 All-Hands Meeting & Holiday Schedule"
                      value={announcementTitle}
                      onChange={(e) => setAnnouncementTitle(e.target.value)}
                      aria-invalid={announcementTitle.length > 0 && !announcementTitle.trim()}
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold">Message *</label>
                    <Textarea aria-label="Message"
                      placeholder="Write your announcement message for employees..."
                      value={announcementMessage}
                      onChange={(e) => setAnnouncementMessage(e.target.value)}
                      rows={4}
                      aria-invalid={announcementMessage.length > 0 && !announcementMessage.trim()}
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold">Priority</label>
                      <Select value={announcementPriority} onValueChange={setAnnouncementPriority}>
                        <SelectTrigger aria-label="Priority" className="h-9">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="LOW">Low</SelectItem>
                          <SelectItem value="MEDIUM">Medium</SelectItem>
                          <SelectItem value="HIGH">High</SelectItem>
                          <SelectItem value="URGENT">Urgent</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold">Target Audience</label>
                      <Select value={announcementRole} onValueChange={setAnnouncementRole}>
                        <SelectTrigger aria-label="Target Audience" className="h-9">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ALL">All Employees</SelectItem>
                          <SelectItem value="EMPLOYEE">Employees Only</SelectItem>
                          <SelectItem value="MANAGER">Managers Only</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <DialogFooter className="pt-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setAnnouncementOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={sendingAnnouncement} className="gap-1.5">
                      {sendingAnnouncement ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                      Send Announcement
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </div>

      {/* Filter and Search Bar */}
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            {/* Filter Tabs */}
            <div className="flex items-center gap-1 overflow-x-auto pb-1 md:pb-0 scrollbar-none">
              {[
                { id: "ALL", label: "All" },
                { id: "TASK", label: "Tasks" },
                { id: "PROJECT", label: "Projects" },
                { id: "MEETING", label: "Meetings" },
                { id: "LEAVE", label: "Leaves" },
                { id: "ANNOUNCEMENT", label: "Announcements" },
              ].map((tab) => (
                <Button
                  key={tab.id}
                  variant={activeTab === tab.id ? "default" : "ghost"}
                  size="sm"
                  onClick={() => setActiveTab(tab.id)}
                  className="text-xs h-8 rounded-full px-3 shrink-0"
                >
                  {tab.label}
                </Button>
              ))}
            </div>

            {/* Unread toggle & Priority Filter */}
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant={unreadOnly ? "secondary" : "outline"}
                size="sm"
                onClick={() => setUnreadOnly(!unreadOnly)}
                className={`text-xs h-8 gap-1.5 ${unreadOnly ? "border-primary text-primary font-semibold" : ""}`}
              >
                <Filter className="h-3.5 w-3.5" />
                Unread Only
              </Button>

              <Select value={priorityFilter} onValueChange={setPriorityFilter}>
                <SelectTrigger aria-label="Priority" className="h-8 text-xs w-[120px]">
                  <SelectValue placeholder="Priority" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Priorities</SelectItem>
                  <SelectItem value="URGENT">Urgent</SelectItem>
                  <SelectItem value="HIGH">High</SelectItem>
                  <SelectItem value="MEDIUM">Medium</SelectItem>
                  <SelectItem value="LOW">Low</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Search Form */}
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input aria-label="Search notifications by title or message content"
                placeholder="Search notifications by title or message content..."
                className="pl-9 h-9 text-xs"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="h-9 px-4 text-xs">
              Search
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Notifications List */}
      <Card>
        <CardHeader className="py-3 px-4 border-b bg-muted/20">
          <CardTitle className="text-sm font-semibold flex items-center justify-between">
            <span>Notification Feed</span>
            <span className="text-xs font-normal text-muted-foreground">
              Showing {notifications.length} item{notifications.length === 1 ? "" : "s"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 divide-y divide-border">
          {feed.isError && notifications.length === 0 ? (
            <div role="alert" className="p-12 text-center space-y-2">
              <AlertTriangle className="h-8 w-8 mx-auto text-destructive opacity-70" />
              <h3 className="font-semibold text-sm text-destructive">Could not load notifications</h3>
              <p className="text-xs text-muted-foreground">{errorMessage(feed.error, "Check your connection and try again.")}</p>
              <Button size="sm" variant="outline" onClick={() => void feed.refetch()}>Retry</Button>
            </div>
          ) : loading && notifications.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground space-y-2">
              <RefreshCw className="h-8 w-8 mx-auto animate-spin opacity-40" />
              <p className="text-xs font-medium">Loading notifications...</p>
            </div>
          ) : notifications.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground space-y-2">
              <Bell className="h-10 w-10 mx-auto opacity-20" />
              <h3 className="font-semibold text-sm">No notifications found</h3>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                {unreadOnly
                  ? "You have read all your notifications!"
                  : "Notifications will appear here when tasks are assigned, meetings scheduled, or announcements posted."}
              </p>
            </div>
          ) : (
            notifications.map((item) => {
              const isUnread = !item.isRead && !item.readAt;
              return (
                <div
                  key={item.id}
                  className={`p-4 transition-colors flex flex-col sm:flex-row items-start justify-between gap-4 ${
                    isUnread ? "bg-primary/5 dark:bg-primary/10 border-l-4 border-l-primary" : "hover:bg-muted/30"
                  }`}
                >
                  <div className="flex items-start gap-3.5 flex-1 min-w-0">
                    <div className="p-2 rounded-lg bg-background border shadow-xs mt-0.5">
                      {getNotificationIcon(item.type)}
                    </div>

                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-foreground">{item.title}</span>
                        {getPriorityBadge(item.priority)}
                        {isUnread && (
                          <Badge variant="default" className="text-xs bg-primary text-primary-foreground px-1.5 py-0">
                            New
                          </Badge>
                        )}
                      </div>

                      <p className="text-xs text-muted-foreground leading-relaxed break-words">
                        {item.message}
                      </p>

                      <div className="flex items-center gap-3 text-xs text-muted-foreground pt-1">
                        <span>
                          {new Date(item.createdAt).toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata",
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        <span>•</span>
                        <span className="uppercase font-mono text-xs">{item.type}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center pt-2 sm:pt-0">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs gap-1"
                      onClick={() => handleItemNavigate(item)}
                    >
                      View Details
                    </Button>

                    {isUnread && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-primary"
                        onClick={() => markAsRead(item.id)}
                        disabled={busyId === item.id}
                        title="Mark as read"
                        aria-label="Mark as read"
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                    )}

                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => deleteNotification(item.id)}
                      disabled={busyId === item.id}
                      title="Delete notification"
                      aria-label="Delete notification"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
