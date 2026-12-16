import { useRef, type ChangeEvent } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/common/confirm-dialog";
import { errorMessage } from "@/lib/api-fetch";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { buildShareUrl } from "../content-constants";
import { patchContentPost, listClientShares, type ShareInfo, type StudioApi } from "./use-studio-api";
import { useOptimisticField } from "./use-optimistic-field";
import type { RevisionDraft } from "./use-revision-draft";
import type { StudioPlayer } from "./use-studio-player";
import {
  approvableIds,
  approvalGate,
  buildRevisionPayload,
  checkStepTransition,
  statusLabel,
} from "./studio-logic";
import { shotKey, shotsOf, scenesOf, type PostRecord, type RevisionTarget, type RoleField, type ShotItem } from "./types";

const EMPTY_QC: Record<string, boolean> = {};
const ALL_QC_PASS: Record<string, boolean> = {
  hookChecked: true,
  brandGuidelinesMatched: true,
  subtitlesVerified: true,
  safeZoneChecked: true,
  audioBalanced: true,
  ctaIncluded: true,
};
const MANAGER_ONLY = "Content approval can only be done by a manager or administrator.";
const CHECK_COOLDOWN_MS = 30_000;

interface Args {
  posts: PostRecord[];
  activePost: PostRecord | null;
  isManagerOrAdmin: boolean;
  onRefresh: () => void;
  api: StudioApi;
  draft: RevisionDraft;
  player: StudioPlayer;
  externalAssetUrl: string;
  setExternalAssetUrl: (v: string) => void;
  setStageFilter: (v: string) => void;
  /** Whether the canvas shows a video player, and how many carousel slides it shows otherwise. */
  isVideo: boolean;
  slideCount: number;
}

function isShareRevoked(share: ShareInfo) {
  return String(share.isRevoked) === "true";
}

function isShareExpired(share: ShareInfo) {
  if (!share.expiresAt) return false;
  const t = new Date(share.expiresAt).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

/** Every user action of the studio, with the guards (role, stage, confirmation, in-flight) in one place. */
export function useStudioActions(args: Args) {
  const { posts, activePost, isManagerOrAdmin, onRefresh, api, draft, player, externalAssetUrl, setExternalAssetUrl, setStageFilter, isVideo, slideCount } = args;
  const confirmAction = useConfirm();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tileFileInputRef = useRef<HTMLInputElement | null>(null);
  const tileTargetId = useRef<string | null>(null);
  const exclusive = useRef(false);
  const lastCheckAt = useRef(0);

  /** Run one approval-style action at a time (a second click while one is in flight does nothing). */
  async function runExclusive(fn: () => Promise<void>) {
    if (exclusive.current) return;
    exclusive.current = true;
    try {
      await fn();
    } finally {
      exclusive.current = false;
    }
  }

  /** The server answers 409 INVALID_TRANSITION when a post is no longer In Review (someone else changed it). */
  const isConflict = (err: unknown) => (err as { status?: number } | null)?.status === 409;

  const requireManager = () => {
    if (isManagerOrAdmin) return true;
    toast.error(MANAGER_ONLY);
    return false;
  };

  // ─── approvals ───────────────────────────────────────────────────────

  const approveInternally = () =>
    runExclusive(async () => {
      if (!activePost || !requireManager()) return;
      const gate = approvalGate(activePost);
      if (!gate.ok) {
        toast.error(gate.reason ?? "This post can't be approved right now.");
        return;
      }
      if (!(await confirmAction({
        title: "Approve this content?",
        description: `${activePost.title ? `"${activePost.title}" will` : "This post will"} be marked internally approved and become ready for client review.`,
        confirmLabel: "Approve",
        destructive: false,
      }))) return;
      try {
        await api.approveInternal.mutateAsync(activePost.id);
        toast.success("Internally approved by a manager. Ready for client review.");
        onRefresh();
      } catch (err) {
        toast.error(errorMessage(err, "Failed to approve internally"));
        if (isConflict(err)) onRefresh(); // 409: the post is no longer In Review, so show its real state
      }
    });

  const approveClient = () =>
    runExclusive(async () => {
      if (!activePost || !requireManager()) return;
      const gate = approvalGate(activePost);
      if (!gate.ok) {
        toast.error(gate.reason ?? "This post can't be approved right now.");
        return;
      }
      if (!(await confirmAction({
        title: "Record client approval?",
        description: `${activePost.title ? `"${activePost.title}"` : "This post"} will be marked approved by the client (and internally, if that is still pending) and moved to Approved. Only do this when the client has actually agreed.`,
        confirmLabel: "Approve as Client",
        destructive: false,
      }))) return;
      try {
        await api.approveClient.mutateAsync(activePost.id);
        toast.success("Client approval recorded. The post is approved and ready to schedule.");
        onRefresh();
      } catch (err) {
        toast.error(errorMessage(err, "Failed to confirm client approval"));
        if (isConflict(err)) onRefresh();
      }
    });

  /** Posts that are checked, visible, and still approvable. Resolves true when something was approved. */
  const batchApprove = (ids: string[], onSuccess?: () => void) =>
    runExclusive(async () => {
      if (!requireManager()) return;
      const targets = approvableIds(posts, ids);
      const skipped = ids.length - targets.length;
      if (targets.length === 0) {
        toast.warning("None of the selected posts are In Review, so there is nothing to approve.");
        return;
      }
      if (!(await confirmAction({
        title: `Approve ${targets.length} post${targets.length === 1 ? "" : "s"}?`,
        description: `Each selected post will be marked approved internally and by the client and moved to Approved.${skipped > 0 ? ` ${skipped} selected post${skipped === 1 ? " is" : "s are"} not In Review and will be skipped.` : ""}`,
        confirmLabel: "Approve",
        destructive: false,
      }))) return;
      try {
        const res = await api.batchApprove.mutateAsync(targets);
        toast.success(`Approved ${res?.count ?? targets.length} post(s).${skipped > 0 ? ` Skipped ${skipped} not in review.` : ""}`);
        onRefresh();
        onSuccess?.();
      } catch (err) {
        toast.error(errorMessage(err, "Batch approval failed"));
      }
    });

  /** Copy the client's existing share link; create one only when the client has none. Never approves. */
  const copyClientLink = () =>
    runExclusive(async () => {
      if (!activePost || !requireManager()) return;
      const clientId = activePost.clientId;
      if (!clientId) {
        toast.error("This post has no client, so there is no client link to copy.");
        return;
      }
      try {
        const shares = await listClientShares(clientId);
        const existing = shares.find((s) => s.clientId === clientId && !isShareRevoked(s) && !isShareExpired(s))
          ?? shares.find((s) => s.clientId === clientId);
        let token: string | null | undefined;
        if (existing) {
          if (isShareRevoked(existing)) {
            toast.error("This client's share link has been revoked. Re-enable or regenerate it in the Share dialog first.");
            return;
          }
          if (isShareExpired(existing)) {
            toast.error("This client's share link has expired. Renew it in the Share dialog first.");
            return;
          }
          token = existing.shareToken;
          if (!token) {
            toast.error("The share link exists but its address is not visible to your role.");
            return;
          }
        } else {
          const created = await api.createShare.mutateAsync({ clientId, label: `${activePost.clientName || "Client"} Calendar` });
          token = created?.shareToken;
          if (!token) throw new Error("The server did not return a share link");
        }
        const url = buildShareUrl(token);
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(url);
            toast.success("Client link copied to the clipboard.");
            return;
          } catch {
            /* fall through to showing the link */
          }
        }
        toast.info(`Couldn't use the clipboard. Client link: ${url}`, { duration: 20000 });
      } catch (err) {
        toast.error(errorMessage(err, "Failed to get the client link"));
      }
    });

  const checkUpcomingApprovals = async () => {
    if (api.checkUpcoming.isPending || exclusive.current) return;
    if (Date.now() - lastCheckAt.current < CHECK_COOLDOWN_MS) {
      toast.info("Approvals were checked a moment ago. Managers have already been notified.");
      return;
    }
    exclusive.current = true;
    try {
      if (!(await confirmAction({
        title: "Notify managers?",
        description: "This scans posts scheduled in the next 2 days that still lack manager approval and sends managers a notification about them.",
        confirmLabel: "Check and notify",
        destructive: false,
      }))) return;
      const data = await api.checkUpcoming.mutateAsync();
      lastCheckAt.current = Date.now();
      if (typeof data?.totalUrgent !== "number") throw new Error("The server sent an unexpected response");
      if (data.totalUrgent > 0) {
        toast.info(`Found ${data.totalUrgent} post(s) needing manager approval within 1-2 days. Managers were notified.`);
        setStageFilter("NEEDS_APPROVAL");
      } else {
        toast.success("All posts scheduled within 1-2 days already have manager approval.");
      }
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to check upcoming approvals"));
    } finally {
      exclusive.current = false;
    }
  };

  // ─── revisions ───────────────────────────────────────────────────────

  const routeRevision = (targetRole: RevisionTarget) =>
    runExclusive(async () => {
      if (!activePost) return;
      if (!draft.revisionNote.trim()) {
        toast.warning("Please type your feedback or revision notes first");
        return;
      }
      try {
        await api.routeRevision.mutateAsync({
          id: activePost.id,
          payload: buildRevisionPayload({
            targetRole,
            revisionNote: draft.revisionNote,
            pin: draft.pendingPin,
            playheadSec: player.currentTime,
            hasPlayer: Boolean(player.videoRef.current),
          }),
        });
        toast.success(`Revision routed to ${targetRole === "EDITOR" ? "Video Editor" : targetRole === "VIDEOGRAPHER" ? "Videographer" : "Strategist"}!`);
        draft.clear();
        onRefresh();
      } catch (err) {
        toast.error(errorMessage(err, "Failed to route revision"));
      }
    });

  // ─── QC checklist and shot list (queued optimistic read-modify-write) ─

  const qc = useOptimisticField<Record<string, boolean>>(
    activePost?.id,
    activePost?.qcChecklist ?? EMPTY_QC,
    async (next, id) => {
      await patchContentPost(id, { qcChecklist: next });
      onRefresh();
    },
    (err) => toast.error(errorMessage(err, "Failed to update QC check")),
  );

  const shots = useOptimisticField<ShotItem[]>(
    activePost?.id,
    shotsOf(activePost),
    async (next, id) => {
      await patchContentPost(id, { shotList: next });
      onRefresh();
    },
    (err) => toast.error(errorMessage(err, "Failed to update shot status")),
  );

  const toggleQcItem = (key: string) => {
    void qc.update((base) => ({ ...base, [key]: !base[key] }));
  };

  const passAllQc = async () => {
    if (!activePost) return;
    if (await qc.update(() => ({ ...ALL_QC_PASS }))) toast.success("All QC checklist items passed!");
  };

  const toggleShotCaptured = (key: string) => {
    void shots.update((base) => base.map((sh, i) => (shotKey(sh, i) === key ? { ...sh, isCaptured: !sh.isCaptured } : sh)));
  };

  // ─── post fields ─────────────────────────────────────────────────────

  const assignRole = async (field: RoleField, value: string) => {
    if (!activePost) return;
    try {
      await api.patchPost.mutateAsync({ id: activePost.id, body: { [field]: value === "UNASSIGNED" ? null : value } });
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to update the assignment"));
    }
  };

  const saveExternalLink = async () => {
    const url = externalAssetUrl.trim();
    if (!activePost || !url || api.patchPost.isPending) return;
    if (!safeHttpUrl(url)) {
      toast.error("Enter a valid http(s) link.");
      return;
    }
    try {
      await api.patchPost.mutateAsync({
        id: activePost.id,
        body: { assetsLink: url, mediaUrls: [url], status: activePost.status === "IDEA" ? "PRODUCTION" : activePost.status },
      });
      toast.success("Asset link attached!");
      setExternalAssetUrl("");
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to attach asset link"));
    }
  };

  /** Pipeline stepper click. */
  const moveToStep = async (targetStatus: string) => {
    if (!activePost || api.patchPost.isPending) return;
    const check = checkStepTransition({ post: activePost, targetStatus, isManager: isManagerOrAdmin });
    if (!check.allowed) {
      if (!check.silent) toast.error(check.reason);
      return;
    }
    if (check.confirm && !(await confirmAction({ ...check.confirm, destructive: false }))) return;
    try {
      await api.patchPost.mutateAsync({ id: activePost.id, body: { status: targetStatus } });
      toast.success(`Moved to ${statusLabel(targetStatus)}.`);
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to change the stage"));
    }
  };

  // ─── uploads ─────────────────────────────────────────────────────────

  const attachFile = async (post: PostRecord, file: File, opts: { replaceSlide: number | null; keepStatus: boolean }) => {
    if (api.uploadAndAttach.isPending) return;
    try {
      await api.uploadAndAttach.mutateAsync({ post, file, ...opts });
      toast.success(opts.keepStatus ? "Creative cut uploaded & attached!" : "Creative asset uploaded & attached!");
      onRefresh();
    } catch (err) {
      toast.error(errorMessage(err, "Failed to upload asset"));
    }
  };

  /** Replace the active post's creative (the video, or the slide on screen in the carousel viewer). */
  const uploadForActivePost = async (file: File) => {
    if (!activePost) return;
    const replaceSlide = !isVideo && slideCount > 0 ? player.activeSlide : null;
    await attachFile(activePost, file, { replaceSlide, keepStatus: false });
  };

  const pickFile = () => fileInputRef.current?.click();

  const onFileChosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await uploadForActivePost(file);
  };

  const pickTileUpload = (postId: string) => {
    tileTargetId.current = postId;
    tileFileInputRef.current?.click();
  };

  const onTileFileChosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const post = posts.find((p) => p.id === tileTargetId.current);
    tileTargetId.current = null;
    // A cut replaces the first slide only and never changes the post's stage.
    if (file && post) await attachFile(post, file, { replaceSlide: 0, keepStatus: true });
  };

  // ─── script / shot-list template ─────────────────────────────────────

  /** True when applying the template would overwrite something the team already wrote or ticked off. */
  const scriptContentSummary = (post: PostRecord) => {
    const shotsNow = shotsOf(post);
    const captured = shotsNow.filter((s) => s.isCaptured).length;
    const hasContent = Boolean(post.conceptHook || post.scriptBody) || scenesOf(post).length > 0 || shotsNow.length > 0;
    return { hasContent, captured, shotCount: shotsNow.length };
  };

  const confirmReplaceScript = async (post: PostRecord) => {
    const { hasContent, captured, shotCount } = scriptContentSummary(post);
    if (!hasContent) return true;
    return confirmAction({
      title: "Replace the existing script and shot list?",
      description: `This post already has a hook, script or shot list${shotCount > 0 ? ` (${shotCount} shot${shotCount === 1 ? "" : "s"}${captured > 0 ? `, ${captured} already marked captured` : ""})` : ""}. The template replaces all of it${captured > 0 ? " and resets the captured progress" : ""}.`,
      confirmLabel: "Replace",
    });
  };

  const applyScript = async (topic: string): Promise<boolean> => {
    if (!activePost || api.applyScriptTemplate.isPending) return false;
    try {
      await api.applyScriptTemplate.mutateAsync({ post: activePost, topic: topic.trim() || activePost.title || "Brand Story" });
      toast.success("Template script, scenes and shot list saved. It is generic placeholder text, not AI-written: edit it before shooting.");
      onRefresh();
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Failed to generate the script template"));
      return false;
    }
  };

  return {
    fileInputRef,
    tileFileInputRef,
    approveInternally,
    approveClient,
    batchApprove,
    copyClientLink,
    checkUpcomingApprovals,
    routeRevision,
    qc,
    shots,
    toggleQcItem,
    passAllQc,
    toggleShotCaptured,
    assignRole,
    saveExternalLink,
    moveToStep,
    uploadForActivePost,
    pickFile,
    onFileChosen,
    pickTileUpload,
    onTileFileChosen,
    confirmReplaceScript,
    applyScript,
  };
}

export type StudioActions = ReturnType<typeof useStudioActions>;
