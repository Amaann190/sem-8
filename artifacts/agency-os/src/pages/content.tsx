import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListContentPosts, useListClients, useCreateCalendarShare, useListCalendarShares,
  getListContentPostsQueryKey,
} from "@workspace/api-client-react";
import { useAssignableUsers } from "@/hooks/use-assignable-users";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { useAuth } from "@/App";
import { useConfirm } from "@/components/common/confirm-dialog";
import { canManageModule, isManagerOrAdminRole, isSuperAdminRole } from "@/lib/permissions";
import { errorMessage } from "@/lib/api-fetch";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MediaLightbox } from "@/components/ui/media-lightbox";
import {
  emptyDraft, buildShareUrl, isPastDate, isNeedsRevision,
  type PostRecord, type PanelState, type PostDraft,
} from "@/components/content/content-constants";
import { ContentShareDialog, type ShareRow } from "@/components/content/content-share-dialog";
import { ContentPostDrawer } from "@/components/content/content-post-drawer";
import { PCApprovalStudio } from "@/components/content/pc-approval-studio";
import { copyText } from "@/components/content/clipboard";
import { useAutoAssignMonth, useContentPostMutations, type PostPayload } from "@/components/content/use-content-api";
import { ContentHeader } from "@/components/content/page/content-header";
import {
  ClientMonthTabs, ShareLinkChips, StatChips, StatusFilterChips, type StatChip,
} from "@/components/content/page/content-toolbar";
import { ContentListView } from "@/components/content/page/list-view";
import { ContentGridView } from "@/components/content/page/grid-view";
import { ContentCalendarView } from "@/components/content/page/calendar-view";
import { DayPostsDialog } from "@/components/content/page/day-posts-dialog";
import { printContentMonth } from "@/components/content/page/print-month";
import { startOfMonthIST } from "@/components/content/page/month";
import {
  groupPostsByDay, isActiveClientLike, isRevisionPost, matchesSearch, matchesStatusFilter, sortPostsBySchedule,
} from "@/components/content/page/filter-posts";
import type {
  ClientChoice, ContentView, LightboxState, StatusFilter, UserOption,
} from "@/components/content/page/types";

const VIEW_STORAGE_KEY = "agencyos_content_view";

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
  const { data: contentHistory, isLoading: isLoadingContentHistory } = useListContentPosts(undefined, {
    query: { enabled: Boolean(user) && !canViewClientDirectory } as never,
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
    const history = [...((contentHistory ?? []) as PostRecord[]), ...posts];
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
  const activePost = panel.mode === "edit" ? (posts.find((p) => p.id === panel.post.id) ?? panel.post) : null;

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

  // Open the post named by ?postId= / ?id= once (a later refetch must not reopen a drawer the user closed).
  const handledDeepLink = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const targetPostId = params.get("postId") || params.get("id");
    if (!targetPostId || handledDeepLink.current === targetPostId || posts.length === 0) return;
    const match = posts.find((p) => p.id === targetPostId);
    if (match) {
      handledDeepLink.current = targetPostId;
      openEdit(match);
    }
  }, [postsData]);

  const handleAutoAssignMonth = async () => {
    if (autoAssign.isPending) return;
    try {
      const data = await autoAssign.mutateAsync({
        month,
        clientId: activeClientId && activeClientId !== "ALL" ? activeClientId : undefined,
      });
      if (data.assignedCount === 0) {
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
    setDraft(emptyDraft(defaultDate ?? "", activeClientId));
    setNewComment("");
    setPanel({ mode: "create", defaultDate });
  }

  function openEdit(post: PostRecord) {
    const freshPost = posts.find((p) => p.id === post.id) || post;
    setDraft({
      title: freshPost.title ?? "",
      platform: freshPost.platform ?? "INSTAGRAM",
      contentType: freshPost.contentType ?? "POST",
      status: freshPost.status ?? "IDEA",
      caption: freshPost.caption ?? "",
      scheduledAt: freshPost.scheduledAt ?? "",
      shootDate: freshPost.shootDate ?? "",
      taskDueDate: freshPost.taskDueDate ?? "",
      clientId: freshPost.clientId ?? "",
      assigneeId: freshPost.assigneeId ?? "",
      publisherId: freshPost.publisherId ?? "",
      assetsLink: freshPost.assetsLink ?? "",
      format: freshPost.format ?? "",
      needsRevision: isNeedsRevision(freshPost.needsRevision),
      approvalStatus: freshPost.approvalStatus ?? "PENDING",
      rejectionNote: freshPost.rejectionNote ?? "",
      customProperties: freshPost.customProperties ?? [],
      comments: freshPost.comments ?? [],
    });
    setNewComment("");
    setPanel({ mode: "edit", post: freshPost });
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

  function savePost(overridePayload?: Partial<PostDraft>) {
    const activeDraft = overridePayload ? { ...draft, ...overridePayload } : draft;

    if (activeDraft.scheduledAt && isPastDate(activeDraft.scheduledAt)) {
      if (
        panel.mode === "create" ||
        (panel.mode === "edit" && activePost && activeDraft.scheduledAt !== activePost.scheduledAt)
      ) {
        toast.error("Post Date cannot be earlier than today's date. Please select today or a future date.");
        return;
      }
    }

    if (activeDraft.shootDate && isPastDate(activeDraft.shootDate)) {
      if (
        panel.mode === "create" ||
        (panel.mode === "edit" && activePost && activeDraft.shootDate !== activePost.shootDate)
      ) {
        toast.error("Shoot Date cannot be earlier than today's date. Please select today or a future date.");
        return;
      }
    }

    const payload: PostPayload = {
      title: activeDraft.title || undefined,
      platform: activeDraft.platform,
      contentType: activeDraft.contentType,
      status: activeDraft.status,
      caption: activeDraft.caption || undefined,
      scheduledAt: activeDraft.scheduledAt || undefined,
      shootDate: activeDraft.shootDate || undefined,
      taskDueDate: activeDraft.taskDueDate || undefined,
      clientId: activeDraft.clientId || null,
      assigneeId: activeDraft.assigneeId && activeDraft.assigneeId !== "none" ? activeDraft.assigneeId : null,
      publisherId: activeDraft.publisherId && activeDraft.publisherId !== "none" ? activeDraft.publisherId : null,
      assetsLink: activeDraft.assetsLink || undefined,
      format: activeDraft.format || undefined,
      needsRevision: String(activeDraft.needsRevision),
      approvalStatus: activeDraft.approvalStatus ?? "PENDING",
      customProperties: activeDraft.customProperties?.length ? activeDraft.customProperties : undefined,
      comments: activeDraft.comments?.length ? activeDraft.comments : undefined,
    };
    if (panel.mode === "create") {
      if (!isManagerOrAdmin) {
        toast.error("Only managers and administrators can create new content posts.");
        return;
      }
      if (create.isPending) return;
      create.mutate(payload, {
        onSuccess: () => {
          toast.success("Post created");
          setPanel({ mode: "closed" });
        },
        onError: (err) => toast.error(errorMessage(err, "Failed to create post")),
      });
    } else if (panel.mode === "edit" && activePost) {
      if (update.isPending) return;
      const body: PostPayload = isManagerOrAdmin
        ? payload
        : {
            assetsLink: activeDraft.assetsLink || undefined,
            comments: activeDraft.comments?.length ? activeDraft.comments : undefined,
          };
      update.mutate(
        { id: activePost.id, data: body },
        {
          onSuccess: () => toast.success("Post saved"),
          onError: (err) => toast.error(errorMessage(err, "Failed to save")),
        },
      );
    }
  }

  function deletePost(id: string) {
    if (remove.isPending) return;
    remove.mutate(
      { id },
      {
        onSuccess: () => {
          toast.success("Post deleted");
          setPanel({ mode: "closed" });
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
        onPrint={() => printContentMonth({ posts: filteredPosts, month: currentMonth, activeClientId, activeClientName: activeClient?.companyName })}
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
        newComment={newComment}
        setNewComment={setNewComment}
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
