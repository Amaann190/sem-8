import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListContentPosts, useListContentPostClients, useListClients, useCreateCalendarShare, useListCalendarShares,
  getListContentPostsQueryKey,
} from "@workspace/api-client-react";
import { useAssignableUsers } from "@/hooks/use-assignable-users";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { useAuth } from "@/App";
import { useConfirm } from "@/components/common/confirm-dialog";
import { canManageModule, isManagerOrAdminRole, isSuperAdminRole } from "@/lib/permissions";
import { ApiError, apiJson, errorMessage } from "@/lib/api-fetch";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MediaLightbox } from "@/components/ui/media-lightbox";
import {
  emptyDraft, buildShareUrl, isPastDate,
  type PostRecord, type PanelState, type PostDraft,
} from "@/components/content/content-constants";
import { ContentShareDialog, type ShareRow } from "@/components/content/content-share-dialog";
import { ContentPostDrawer } from "@/components/content/content-post-drawer";
import { PCApprovalStudio } from "@/components/content/pc-approval-studio";
import { changedPayload, draftFromPost, draftToPayload, mergeDraft } from "@/components/content/post-draft";
import { copyText } from "@/components/content/clipboard";
import { storeInLists, useAutoAssignMonth, useContentPostMutations, type PostPayload } from "@/components/content/use-content-api";
import { ContentHeader } from "@/components/content/page/content-header";
import {
  ClientMonthTabs, ShareLinkChips, StatChips, StatusFilterChips, type StatChip,
} from "@/components/content/page/content-toolbar";
import { ContentListView } from "@/components/content/page/list-view";
import { ContentGridView } from "@/components/content/page/grid-view";
import { ContentCalendarView } from "@/components/content/page/calendar-view";
import { DayPostsDialog } from "@/components/content/page/day-posts-dialog";
import { printContentMonth } from "@/components/content/page/print-month";
import { monthKeyToDate, startOfMonthIST } from "@/components/content/page/month";
import {
  groupPostsByDay, isActiveClientLike, isRevisionPost, matchesSearch, matchesStatusFilter, sortPostsBySchedule,
} from "@/components/content/page/filter-posts";
import type {
  ClientChoice, ContentView, LightboxState, StatusFilter, UserOption,
} from "@/components/content/page/types";

const VIEW_STORAGE_KEY = "agencyos_content_view";

/** The list row of a post, unless the copy at hand is newer (the list may still be loading after a change). */
function newestOf(listed: PostRecord | undefined, post: PostRecord): PostRecord {
  return listed && (listed.version ?? 0) >= (post.version ?? 0) ? listed : post;
}

export default function ContentPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirmAction = useConfirm();

  const isManagerOrAdmin = Boolean(
    isManagerOrAdminRole(user) ||
    user?.isDelegatedAdmin ||
    isSuperAdminRole(user?.systemRole ?? user?.role)
  );

  const [currentMonth, setCurrentMonth] = useState<Date>(startOfMonthIST);
  const [activeClientId, setActiveClientId] = useState<string>("");
  const [shareClientId, setShareClientId] = useState("");
  const [view, setView] = useState<ContentView>(() => {
    if (typeof window !== "undefined") {
      const saved = sessionStorage.getItem(VIEW_STORAGE_KEY);
      if (saved === "list" || saved === "calendar" || saved === "grid") return saved;
      if (saved === "studio" && isManagerOrAdmin) return "studio";
    }
    return isManagerOrAdmin ? "studio" : "calendar";
  });
  const [lightboxState, setLightboxState] = useState<LightboxState>({ open: false, items: [] });

  // Strict rule: Employees with content calendar access CANNOT access Studio; only Calendar, Grid, and List
  useEffect(() => {
    if (!user) return;
    if (!isManagerOrAdmin && view === "studio") {
      setView("calendar");
      if (typeof window !== "undefined") sessionStorage.setItem(VIEW_STORAGE_KEY, "calendar");
    }
  }, [isManagerOrAdmin, view, user]);

  const handleSetView = (newView: ContentView) => {
    if (newView === "studio" && !isManagerOrAdmin) {
      toast.error("Studio and content approvals are restricted to managers and administrators.");
      return;
    }
    setView(newView);
    if (typeof window !== "undefined") sessionStorage.setItem(VIEW_STORAGE_KEY, newView);
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [panel, setPanel] = useState<PanelState>({ mode: "closed" });
  const [draft, setDraft] = useState<PostDraft>(emptyDraft());
  // The server's values as last seen: whatever differs from them is the user's unsaved edit.
  const [baseline, setBaselineState] = useState<PostDraft>(emptyDraft());
  const baselineNow = useRef(baseline); // for answers that arrive after a newer version was loaded
  const setBaseline = (next: PostDraft) => {
    baselineNow.current = next;
    setBaselineState(next);
  };
  // What the drawer shows right now, for answers that arrive after it was closed or moved to another post.
  const panelNow = useRef(panel);
  panelNow.current = panel;
  const panelSession = useRef(0);
  const [newComment, setNewComment] = useState("");
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [selectedDayViewDate, setSelectedDayViewDate] = useState<string | null>(null);

  const users: UserOption[] = useAssignableUsers() ?? [];

  const month = format(currentMonth, "yyyy-MM");
  const canViewClientDirectory = canManageModule(user, "clients");
  const { data: clientDirectory, isLoading: isLoadingClientDirectory } = useListClients(undefined, {
    query: { enabled: Boolean(user) && canViewClientDirectory } as never,
  });
  // The key starts like the post lists' keys, so whatever refreshes those also refreshes this one.
  const { data: contentHistory, isLoading: isLoadingContentHistory } = useListContentPostClients({
    query: { queryKey: [...getListContentPostsQueryKey(), "clients"], enabled: Boolean(user) && !canViewClientDirectory },
  });
  const { data: postsData, isLoading, isError: postsFailed, error: postsError, refetch: refetchPosts } = useListContentPosts({
    clientId: activeClientId || undefined,
    month: view === "calendar" ? month : undefined,
  });
  const posts = (postsData ?? []) as PostRecord[];

  // Content is shown for ACTIVE clients only
  const clients = useMemo<ClientChoice[]>(() => {
    const activeDirectory = (clientDirectory ?? []).filter((c) => isActiveClientLike((c as { status?: string | null }).status, c.category));
    const activeDirectoryIds = new Set(activeDirectory.map((c) => c.id));
    const history = [...(contentHistory ?? []), ...posts];
    const choices: ClientChoice[] = [
      ...(canViewClientDirectory ? activeDirectory.map((c) => ({ id: c.id, companyName: c.companyName })) : []),
      ...history
        .filter((post) => {
          if (!post.clientId) return false;
          if (canViewClientDirectory) return activeDirectoryIds.has(post.clientId);
          return isActiveClientLike(post.clientStatus, post.clientCategory);
        })
        .map((post) => ({ id: post.clientId as string, companyName: post.clientName || "Client" })),
    ];
    return Array.from(new Map(choices.map((c) => [c.id, c])).values());
  }, [clientDirectory, contentHistory, postsData, canViewClientDirectory]);
  const activeClientIds = new Set(clients.map((c) => c.id));
  const isLoadingClients = canViewClientDirectory
    ? isLoadingClientDirectory
    : Boolean(user) && isLoadingContentHistory;

  const { data: existingSharesData, refetch: refetchShares } = useListCalendarShares(
    shareClientId ? { clientId: shareClientId } : undefined,
    { query: { enabled: showShareModal && Boolean(shareClientId) } as never },
  );
  const existingShares = existingSharesData as ShareRow[] | undefined;
  const chipShares = useMemo(
    () => (activeClientId ? ((existingSharesData ?? []) as ShareRow[]) : []),
    [activeClientId, existingSharesData],
  );

  const shareClientName = clients.find((c) => c.id === shareClientId)?.companyName || "";
  const activeClient = clients.find((c) => c.id === activeClientId);
  const activePost = panel.mode === "edit" ? newestOf(posts.find((p) => p.id === panel.post.id), panel.post) : null;

  // ─── mutations ───────────────────────────────────────────────────────────────────────────────
  const { create, update, remove } = useContentPostMutations();
  const autoAssign = useAutoAssignMonth();
  const shareMutation = useCreateCalendarShare({
    mutation: {
      onSuccess: async (share) => {
        const url = buildShareUrl(share.shareToken);
        if (await copyText(url)) {
          setCopiedShareId(share.id);
          toast.success("Share link copied to clipboard!");
          setTimeout(() => setCopiedShareId(null), 3000);
        } else {
          toast.error("Share link created, but automatic copying was blocked. Copy it from the link list.");
        }
        qc.invalidateQueries({ queryKey: ["/api/content-posts/shares"] });
      },
      onError: (err) => toast.error(errorMessage(err, "Failed to generate share link")),
    },
  });

  // A refetch of the open post updates the fields the user has not edited.
  useEffect(() => {
    if (!activePost) return;
    const fresh = draftFromPost(activePost);
    const before = baselineNow.current;
    setDraft((d) => mergeDraft(d, before, fresh));
    setBaseline(fresh);
  }, [activePost]);

  // Open the post named by ?postId= / ?id= (notifications link here), whatever month or client is on screen.
  const search = useSearch();
  const [location, navigate] = useLocation();
  useEffect(() => {
    const params = new URLSearchParams(search);
    const targetPostId = params.get("postId") || params.get("id");
    if (!user || !targetPostId) return;
    navigate(location, { replace: true }); // handled: the same link works again later
    apiJson<PostRecord>(`/api/content/${encodeURIComponent(targetPostId)}`)
      .then((post) => {
        if (post.scheduledAt) setCurrentMonth(monthKeyToDate(post.scheduledAt.slice(0, 7)));
        openEdit(post);
      })
      .catch((err) => toast.error(errorMessage(err, "Could not open that post")));
  }, [search, user]);

  const handleAutoAssignMonth = async () => {
    if (autoAssign.isPending) return;
    // Only the calendar shows which month is selected, so name it before assigning from another view.
    if (view !== "calendar") {
      const ok = await confirmAction({
        title: `Auto-assign posts for ${format(currentMonth, "MMMM yyyy")}?`,
        description: `Unassigned posts of ${activeClient?.companyName ?? "all clients"} in that month get an assignee. To pick another month, switch to the Calendar view.`,
        confirmLabel: "Auto-assign",
        destructive: false,
      });
      if (!ok) return;
    }
    try {
      const data = await autoAssign.mutateAsync({
        month,
        clientId: activeClientId && activeClientId !== "ALL" ? activeClientId : undefined,
      });
      if (data.skippedCount) {
        toast.warning(`Assigned ${data.assignedCount} post(s). ${data.skippedCount} left unassigned: no active designer or video editor for them.`);
      } else if (data.assignedCount === 0) {
        toast.info("All posts for this month already have assignees.");
      } else {
        toast.success(`Auto-assigned ${data.assignedCount} post(s) with 3-day-prior deadlines.`);
      }
    } catch (err) {
      toast.error(errorMessage(err, "Auto-assign failed"));
    }
  };

  function openCreate(defaultDate?: string) {
    if (!isManagerOrAdmin) {
      toast.error("Only managers and administrators can create new content posts.");
      return;
    }
    if (defaultDate && isPastDate(defaultDate)) {
      toast.error("Cannot schedule content for past dates. Please select today or a future date.");
      return;
    }
    const blank = emptyDraft(defaultDate ?? "", activeClientId);
    setDraft(blank);
    setBaseline(blank);
    setNewComment("");
    panelSession.current += 1;
    setPanel({ mode: "create", defaultDate });
  }

  function openEdit(post: PostRecord) {
    const freshPost = newestOf(posts.find((p) => p.id === post.id), post);
    const opened = draftFromPost(freshPost);
    setDraft(opened);
    setBaseline(opened);
    setNewComment("");
    panelSession.current += 1;
    setPanel({ mode: "edit", post: freshPost });
  }

  /** Loads the open post again after a 409. It may not be in the list on screen, which is all a refresh reloads. */
  async function reloadPost(id: string) {
    try {
      const post = await apiJson<PostRecord>(`/api/content/${encodeURIComponent(id)}`);
      storeInLists(qc, post);
      // Writing to a list marks it as fresh, so ask for a reload again: the post may belong to another month now.
      qc.invalidateQueries({ queryKey: getListContentPostsQueryKey() });
      setPanel((p) => (p.mode === "edit" && p.post.id === id ? { mode: "edit", post: newestOf(p.post, post) } : p));
    } catch {
      // The message about the conflict is already on screen.
    }
  }

  /** PATCH a post with one or two fields and toast the outcome; a failed write never shows a success toast. */
  function patchPost(postId: string, data: PostPayload, successMessage: string) {
    if (update.isPending) return;
    update.mutate(
      { id: postId, data },
      {
        onSuccess: () => toast.success(successMessage),
        onError: (err) => toast.error(errorMessage(err, "Failed to save")),
      },
    );
  }

  const handleQuickAssign = (postId: string, assigneeId: string) => {
    if (!isManagerOrAdmin) {
      toast.error("Only managers and administrators can assign or unassign team members.");
      return;
    }
    const none = assigneeId === "none" || !assigneeId;
    const targetName = users.find((u) => u.id === assigneeId)?.name || "Unassigned";
    patchPost(
      postId,
      { assigneeId: none ? null : assigneeId },
      none ? "Post unassigned" : `Task assigned to ${targetName}! Synced with Task Board.`,
    );
  };

  const handleQuickPublisherAssign = (postId: string, publisherId: string) => {
    if (!isManagerOrAdmin) {
      toast.error("Only managers and administrators can assign publishers.");
      return;
    }
    const none = publisherId === "none" || !publisherId;
    const targetName = users.find((u) => u.id === publisherId)?.name || "Unassigned";
    patchPost(
      postId,
      { publisherId: none ? null : publisherId },
      none ? "Publisher unassigned" : `Publishing authority assigned to ${targetName}`,
    );
  };

  const handleMarkPublished = async (postId: string) => {
    const ok = await confirmAction({
      title: "Mark this post as Posted / Done?",
      description: "Confirms the post is live at the client.",
      confirmLabel: "Mark done",
      destructive: false,
    });
    if (!ok) return;
    patchPost(postId, { status: "PUBLISHED" }, "Post marked as Published / Done at client!");
  };

  /** Resolves true once the server has stored the change. */
  async function savePost(overridePayload?: Partial<PostDraft>): Promise<boolean> {
    const activeDraft = overridePayload ? { ...draft, ...overridePayload } : draft;
    const isCreate = panel.mode === "create";
    const session = panelSession.current;

    if (activeDraft.scheduledAt && isPastDate(activeDraft.scheduledAt) && (isCreate || activeDraft.scheduledAt !== baseline.scheduledAt)) {
      toast.error("Post Date cannot be earlier than today's date. Please select today or a future date.");
      return false;
    }
    if (activeDraft.shootDate && isPastDate(activeDraft.shootDate) && (isCreate || activeDraft.shootDate !== baseline.shootDate)) {
      toast.error("Shoot Date cannot be earlier than today's date. Please select today or a future date.");
      return false;
    }

    if (isCreate) {
      if (!isManagerOrAdmin) {
        toast.error("Only managers and administrators can create new content posts.");
        return false;
      }
      if (create.isPending) return false;
      const payload: PostPayload = Object.fromEntries(
        Object.entries(draftToPayload(activeDraft)).filter(([key, value]) => value !== null || key === "clientId"),
      );
      if (activeDraft.comments.length) payload.comments = activeDraft.comments;
      try {
        await create.mutateAsync(payload);
      } catch (err) {
        toast.error(errorMessage(err, "Failed to create post"));
        return false;
      }
      toast.success("Post created");
      if (panelSession.current === session && panelNow.current.mode === "create") setPanel({ mode: "closed" });
      return true;
    }

    if (panel.mode !== "edit" || !activePost || update.isPending) return false;
    const changes = changedPayload(baseline, activeDraft);
    // Without manage rights only the deliverable link can be edited here.
    const body: PostPayload = isManagerOrAdmin
      ? changes
      : "assetsLink" in changes
        ? { assetsLink: changes.assetsLink, ...(changes.version !== undefined ? { version: changes.version } : {}) }
        : {};
    if (Object.keys(body).length === 0) {
      toast.info("No changes to save");
      return false;
    }
    try {
      const row = await update.mutateAsync({ id: activePost.id, data: body });
      const saved = { ...activePost, ...row };
      const open = panelNow.current;
      // Somebody may have changed the post again and the list already shows it: this older answer must not replace that.
      const overtaken = (baselineNow.current.version ?? 0) > (saved.version ?? 0);
      if (open.mode === "edit" && open.post.id === saved.id && !overtaken) {
        setPanel({ mode: "edit", post: saved });
        // Not after the post was closed and opened again: that form follows the stored post by itself.
        if (panelSession.current === session) {
          const stored = draftFromPost(saved);
          setDraft((d) => mergeDraft(d, draft, stored)); // what was typed while saving stays
          setBaseline(stored);
        }
      }
    } catch (err) {
      toast.error(errorMessage(err, "Failed to save"));
      if (err instanceof ApiError && err.status === 409) await reloadPost(activePost.id);
      return false;
    }
    toast.success("Post saved");
    return true;
  }

  function deletePost(id: string) {
    if (remove.isPending) return;
    remove.mutate(
      { id },
      {
        onSuccess: () => {
          toast.success("Post deleted");
          setPanel((p) => (p.mode === "edit" && p.post.id === id ? { mode: "closed" } : p));
        },
        onError: (err) => toast.error(errorMessage(err, "Failed to delete post")),
      },
    );
  }

  async function confirmDeletePost(post: PostRecord) {
    const ok = await confirmAction({
      title: `Delete post${post.title ? ` "${post.title}"` : ""}?`,
      description: "This deletes the content post.",
      confirmLabel: "Delete",
    });
    if (ok) deletePost(post.id);
  }

  function copyExistingShare(shareToken: string | undefined | null, shareId: string) {
    if (!shareToken) {
      toast.error("Only managers can copy this share link.");
      return;
    }
    void copyText(buildShareUrl(shareToken)).then((copied) => {
      if (!copied) {
        toast.error("Clipboard access was blocked. Please copy the link manually.");
        return;
      }
      setCopiedShareId(shareId);
      toast.success("Link copied!");
      setTimeout(() => setCopiedShareId(null), 3000);
    });
  }

  function openShareDialog() {
    setShareClientId(activeClientId);
    setShowShareModal(true);
  }

  // ─── derived lists ───────────────────────────────────────────────────────────────────────────
  const filteredPosts = sortPostsBySchedule(
    posts.filter((p) => {
      if (p.clientId && activeClientIds.size > 0 && !activeClientIds.has(p.clientId)) return false;
      if (p.clientStatus && !isActiveClientLike(p.clientStatus, p.clientCategory)) return false;
      return matchesStatusFilter(p, statusFilter) && matchesSearch(p, searchQuery);
    }),
  );
  const postsByDay = groupPostsByDay(filteredPosts);
  const isPending = create.isPending || update.isPending;

  const totalPublished = posts.filter((p) => p.status === "PUBLISHED" || p.status === "POSTED" || p.status === "COMPLETED").length;
  const totalScheduled = posts.filter((p) => p.status === "SCHEDULED").length;
  const totalNeedsRevision = posts.filter(isRevisionPost).length;
  const contentStatChips: StatChip[] = [
    { label: view === "calendar" ? "Posts This Month" : "Total Posts", value: posts.length, accent: "border-l-primary" },
    { label: "Published", value: totalPublished, accent: "border-l-emerald-500" },
    { label: "Scheduled", value: totalScheduled, accent: "border-l-blue-500" },
    { label: "Needs Revision", value: totalNeedsRevision, accent: totalNeedsRevision > 0 ? "border-l-amber-400" : "border-l-slate-300" },
  ];

  const studioActive = view === "studio" && isManagerOrAdmin;

  return (
    <div className={cn("animated-fade-in", studioActive ? "p-2 sm:p-3 space-y-2 h-[calc(100dvh-68px)] flex flex-col" : "p-6 space-y-6")}>
      <ContentHeader
        view={view}
        canManage={isManagerOrAdmin}
        activeClientId={activeClientId}
        activeClientName={activeClient?.companyName}
        postCount={posts.length}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        autoAssigning={autoAssign.isPending}
        onSetView={handleSetView}
        onShare={openShareDialog}
        onPrint={() => printContentMonth({ posts: filteredPosts, month: view === "calendar" ? currentMonth : undefined, activeClientId, activeClientName: activeClient?.companyName })}
        onAutoAssign={handleAutoAssignMonth}
        onAdd={() => openCreate()}
      />

      {isLoading ? (
        <div className="grid grid-cols-1 gap-2">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16" />)}
        </div>
      ) : postsFailed ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center">
          <AlertTriangle className="h-8 w-8 text-destructive" />
          <p className="text-sm font-medium">Could not load content posts</p>
          <p className="text-xs text-muted-foreground">{errorMessage(postsError, "The server did not respond.")}</p>
          <Button size="sm" variant="outline" onClick={() => refetchPosts()}>Try again</Button>
        </div>
      ) : studioActive ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <PCApprovalStudio
            posts={posts}
            clients={clients}
            users={users as never}
            onRefresh={() => qc.invalidateQueries({ queryKey: getListContentPostsQueryKey() })}
            onOpenEdit={(post) => openEdit(post)}
          />
        </div>
      ) : (
        <>
          <StatChips chips={contentStatChips} />

          {chipShares.length > 0 && (
            <ShareLinkChips shares={chipShares} copiedShareId={copiedShareId} onCopy={copyExistingShare} />
          )}

          <ClientMonthTabs
            currentMonth={currentMonth}
            onMonthChange={setCurrentMonth}
            showMonth={view === "calendar"}
            clients={clients}
            activeClientId={activeClientId}
            onClientChange={setActiveClientId}
          />

          <StatusFilterChips statusFilter={statusFilter} onStatusFilterChange={setStatusFilter} />

          {view === "list" ? (
            <ContentListView
              posts={filteredPosts}
              users={users}
              activeClientId={activeClientId}
              activeClientName={activeClient?.companyName}
              searchQuery={searchQuery}
              canManage={isManagerOrAdmin}
              onOpen={openEdit}
              onAssign={handleQuickAssign}
              onDelete={confirmDeletePost}
            />
          ) : view === "grid" ? (
            <ContentGridView
              posts={filteredPosts}
              clients={clients}
              activeClientId={activeClientId}
              activeClientName={activeClient?.companyName}
              searchQuery={searchQuery}
              canManage={isManagerOrAdmin}
              onOpen={openEdit}
              onAdd={() => openCreate()}
              onPreview={setLightboxState}
            />
          ) : (
            <ContentCalendarView
              currentMonth={currentMonth}
              postsByDay={postsByDay}
              users={users}
              clients={clients}
              activeClientId={activeClientId}
              canManage={isManagerOrAdmin}
              onOpenDay={setSelectedDayViewDate}
              onCreateOn={openCreate}
              onOpen={openEdit}
              onAssign={handleQuickAssign}
              onPreview={setLightboxState}
            />
          )}
        </>
      )}

      {/* Slide-over Panel */}
      <ContentPostDrawer
        panel={panel}
        setPanel={setPanel}
        draft={draft}
        setDraft={setDraft}
        activePost={activePost}
        activeClient={activeClient}
        clients={clients}
        clientsLoading={isLoadingClients}
        users={users}
        isPending={isPending}
        savePost={savePost}
        onDelete={deletePost}
        isDeleting={remove.isPending}
        reloadPost={reloadPost}
        newComment={newComment}
        setNewComment={setNewComment}
        isDirty={
          Object.keys(changedPayload(baseline, draft)).length > 0 ||
          Boolean(newComment.trim()) ||
          (panel.mode === "create" && draft.comments.length > 0) // sent with the new post, so lost when it is discarded
        }
        canManage={isManagerOrAdmin}
      />

      {/* Share Calendar Management Modal */}
      <ContentShareDialog
        open={showShareModal}
        onOpenChange={setShowShareModal}
        clientId={shareClientId}
        onClientIdChange={setShareClientId}
        clients={clients}
        clientsLoading={isLoadingClients}
        clientName={shareClientName}
        existingShares={existingShares}
        shareMutation={shareMutation}
        refetchShares={refetchShares}
      />

      <DayPostsDialog
        date={selectedDayViewDate}
        posts={posts}
        users={users}
        clients={clients}
        activeClientId={activeClientId}
        currentUserId={user?.id}
        canManage={isManagerOrAdmin}
        onClose={() => setSelectedDayViewDate(null)}
        onOpen={openEdit}
        onCreateOn={openCreate}
        onAssign={handleQuickAssign}
        onAssignPublisher={handleQuickPublisherAssign}
        onMarkDone={handleMarkPublished}
        onPreview={setLightboxState}
      />

      {/* Deliverable Artwork Lightbox Preview */}
      <MediaLightbox
        open={lightboxState.open}
        onOpenChange={(open) => setLightboxState((prev) => ({ ...prev, open }))}
        items={lightboxState.items}
        title={lightboxState.title}
        subtitle={lightboxState.subtitle}
      />
    </div>
  );
}
