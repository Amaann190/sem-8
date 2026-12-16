/**
 * PC Approval Studio: the manager's review workspace (queue, canvas, approval, revisions).
 *
 * This file owns the shared state and wires the pieces together; the panels live in `./pc-approval-studio/`:
 *   QueuePane / CenterPane (PlayerPanel, BriefPanel, ShotsPanel, ComparePanel, GridPanel) / DecisionPane
 *   + FastTrackDialog, ScriptTemplateDialog, TeleprompterDialog
 * Network calls are in `use-studio-api.ts`, user actions in `use-studio-actions.ts`, and the pure rules
 * (month rule, approval gating, stepper transitions) in `studio-logic.ts`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/App";
import { isManagerOrAdminRole } from "@/lib/permissions";
import { CenterPane } from "./pc-approval-studio/CenterPane";
import { DecisionPane } from "./pc-approval-studio/DecisionPane";
import { FastTrackDialog } from "./pc-approval-studio/FastTrackDialog";
import { QueuePane } from "./pc-approval-studio/QueuePane";
import { ScriptTemplateDialog } from "./pc-approval-studio/ScriptTemplateDialog";
import { StudioToolbar } from "./pc-approval-studio/StudioToolbar";
import { TeleprompterDialog } from "./pc-approval-studio/TeleprompterDialog";
import { formatMonthKey } from "./pc-approval-studio/format-date";
import { carouselSlidesOf, isVideoPost, parseMediaUrl, primaryMediaOf } from "./pc-approval-studio/media";
import { StudioContext, type StudioContextValue } from "./pc-approval-studio/studio-context";
import { approvableIds, clientGridPosts } from "./pc-approval-studio/studio-logic";
import { useRevisionDraft } from "./pc-approval-studio/use-revision-draft";
import { useStudioActions } from "./pc-approval-studio/use-studio-actions";
import { useStudioApi } from "./pc-approval-studio/use-studio-api";
import { useStudioFilters } from "./pc-approval-studio/use-studio-filters";
import { useStudioPlayer } from "./pc-approval-studio/use-studio-player";
import type { CenterMode, PostRecord, StudioProps } from "./pc-approval-studio/types";

export { parseMediaUrl } from "./pc-approval-studio/media";

export function PCApprovalStudio({ posts, clients, users = [], onRefresh, onOpenEdit }: StudioProps) {
  const { user } = useAuth();
  const isManagerOrAdmin = isManagerOrAdminRole(user);
  const api = useStudioApi();
  const filters = useStudioFilters(posts);
  const { filteredPosts, monthPosts, selectedMonth, setStageFilter } = filters;

  // Selection and view state
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [centerMode, setCenterMode] = useState<CenterMode>("PLAYER");
  const [externalAssetUrl, setExternalAssetUrl] = useState("");
  const [showFastTrackModal, setShowFastTrackModal] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [scriptTopic, setScriptTopic] = useState("");
  const [showTeleprompterModal, setShowTeleprompterModal] = useState(false);

  // 3x3 grid settings
  const [gridPage, setGridPage] = useState(0);
  const [deviceFrame, setDeviceFrame] = useState<"PHONE" | "CANVAS">("PHONE");
  const [showSafeZones, setShowSafeZones] = useState(false);

  // The post under review: the selected one while it is listed, else the first listed post.
  const activePost: PostRecord | null =
    filteredPosts.find((p) => p.id === selectedPostId) ||
    filteredPosts[0] ||
    monthPosts.find((p) => p.id === selectedPostId) ||
    monthPosts[0] ||
    null;

  // Media of the active post
  const primaryMediaUrl = primaryMediaOf(activePost);
  const parsedMedia = parseMediaUrl(primaryMediaUrl);
  const isVideo = isVideoPost(activePost, parsedMedia);
  const carouselSlides = carouselSlidesOf(activePost);

  const player = useStudioPlayer(activePost?.id);
  const draft = useRevisionDraft(activePost?.id);
  const actions = useStudioActions({
    posts,
    activePost,
    isManagerOrAdmin,
    onRefresh,
    api,
    draft,
    player,
    externalAssetUrl,
    setExternalAssetUrl,
    setStageFilter,
    isVideo,
    slideCount: carouselSlides.length,
  });

  // Checked posts that are still listed and approvable (a filter change silently drops hidden ones).
  const visibleSelectedIds = useMemo(() => approvableIds(filteredPosts, selectedIds), [filteredPosts, selectedIds]);

  // Auto-select the first post.
  useEffect(() => {
    if (activePost && !selectedPostId) setSelectedPostId(activePost.id);
  }, [activePost?.id, selectedPostId]);

  // Per-post temporary state. Keyed on the post id only: a data refetch must never wipe typed input.
  useEffect(() => {
    setExternalAssetUrl("");
  }, [activePost?.id]);

  // Keep the selected post on the visible page of the 3x3 grid.
  const postsRef = useRef(posts);
  postsRef.current = posts;
  useEffect(() => {
    if (!activePost) return;
    const idx = clientGridPosts(postsRef.current, activePost).findIndex((p) => p.id === activePost.id);
    if (idx !== -1) setGridPage(Math.floor(idx / 9));
  }, [activePost?.id]);

  // Keyboard: J / Down (next), K / Up (prev), Space (play/pause), A (approve)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore shortcuts with modifiers (Ctrl/Cmd+A select-all, Ctrl+K palette, ...), key repeats, and anything
      // typed into form fields, rich text, an open dialog or a Select / menu list.
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (target?.isContentEditable) return;
      if (target?.closest?.('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [contenteditable="true"]')) return;
      // Space on a focused button/link must press that control, not toggle the player.
      if (e.code === "Space" && (tag === "button" || tag === "a")) return;

      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const currIdx = filteredPosts.findIndex((p) => p.id === activePost?.id);
        if (currIdx < filteredPosts.length - 1) setSelectedPostId(filteredPosts[currIdx + 1].id);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const currIdx = filteredPosts.findIndex((p) => p.id === activePost?.id);
        if (currIdx > 0) setSelectedPostId(filteredPosts[currIdx - 1].id);
      } else if (e.code === "Space" && centerMode === "PLAYER") {
        e.preventDefault();
        player.togglePlay();
      } else if (e.key === "a" || e.key === "A") {
        if (!activePost) return;
        if (!isManagerOrAdmin) {
          toast.error("Content approval can only be done by a manager or administrator.");
        } else {
          void actions.approveInternally();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [filteredPosts, activePost, centerMode, isManagerOrAdmin, actions, player]);

  const selectFromGrid = (post: PostRecord) => {
    const revealed = filters.revealPost(post);
    setSelectedPostId(post.id);
    if (revealed) toast.info("Filters were cleared so this post shows in the queue.");
  };

  const openScriptTemplate = async () => {
    if (!activePost) return;
    if (!(await actions.confirmReplaceScript(activePost))) return;
    setScriptTopic(activePost.title || "");
    setShowScriptModal(true);
  };

  const studio: StudioContextValue = {
    posts,
    clients,
    users,
    isManagerOrAdmin,
    activePost,
    onRefresh,
    onOpenEdit,
    setSelectedPostId,
    selectFromGrid,
    centerMode,
    setCenterMode,
    openScriptTemplate,
    openTeleprompter: () => setShowTeleprompterModal(true),
    isSubmitting:
      api.approveInternal.isPending ||
      api.approveClient.isPending ||
      api.batchApprove.isPending ||
      api.routeRevision.isPending ||
      api.createShare.isPending,
    isUploadingMedia: api.uploadAndAttach.isPending,
    player,
    draft,
    actions,
    api,
    media: { primaryMediaUrl, parsedMedia, isVideo, carouselSlides },
    externalAssetUrl,
    setExternalAssetUrl,
    grid: { gridPage, setGridPage, deviceFrame, setDeviceFrame, showSafeZones, setShowSafeZones },
  };

  return (
    <StudioContext.Provider value={studio}>
      <div className="flex flex-col h-[calc(100dvh-8.5rem)] min-h-[600px] bg-background border rounded-xl overflow-hidden shadow-xs">
        {/* Hidden file input for Replace Cut and Browse Local File */}
        <input
          type="file"
          ref={actions.fileInputRef}
          onChange={actions.onFileChosen}
          className="hidden"
          accept="image/*,video/*,application/pdf"
        />
        {/* Hidden file input for Direct 3x3 Tile Upload */}
        <input
          type="file"
          ref={actions.tileFileInputRef}
          onChange={actions.onTileFileChosen}
          className="hidden"
          accept="image/*,video/*"
        />

        <StudioToolbar
          filteredCount={filteredPosts.length}
          monthLabel={selectedMonth === "ALL" ? "All Months" : formatMonthKey(selectedMonth, "MMM yyyy")}
          onFastTrack={() => setShowFastTrackModal(true)}
        />

        {/* Main 3-pane full-viewport layout */}
        <div className="flex flex-1 overflow-hidden">
          <QueuePane
            filters={filters}
            selectedIds={visibleSelectedIds}
            onToggleSelect={(id) =>
              setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
            }
            onClearSelection={() => setSelectedIds([])}
          />
          <CenterPane />
          <DecisionPane />
        </div>

        <FastTrackDialog open={showFastTrackModal} onOpenChange={setShowFastTrackModal} />
        <ScriptTemplateDialog
          open={showScriptModal}
          onOpenChange={setShowScriptModal}
          topic={scriptTopic}
          onTopicChange={setScriptTopic}
        />
        <TeleprompterDialog open={showTeleprompterModal} onOpenChange={setShowTeleprompterModal} />
      </div>
    </StudioContext.Provider>
  );
}
