import { useRef } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAuth } from "@/App";
import { isManagerOrAdminRole } from "@/lib/permissions";
import { FileText, Trash2, Send } from "lucide-react";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { PLATFORM_OPTIONS, type PanelState, type PostDraft, type PostRecord } from "./content-constants";
import { DeliveryLifecyclePanel } from "./DeliveryLifecyclePanel";
import { ClientFeedbackPanel } from "./drawer/client-feedback-panel";
import { BasicInfoSection } from "./drawer/basic-info-section";
import { AssignmentSection } from "./drawer/assignment-section";
import { SchedulingSection } from "./drawer/scheduling-section";
import { AssetsSection } from "./drawer/assets-section";
import { ExtrasSection } from "./drawer/extras-section";
import { ActivityTimeline } from "./drawer/activity-timeline";
import { CommentsSection } from "./drawer/comments-section";
import type { ClientOption, DraftSetField, UserOption } from "./drawer/types";

interface ContentPostDrawerProps {
  panel: PanelState;
  setPanel: (panel: PanelState) => void;
  draft: PostDraft;
  setDraft: React.Dispatch<React.SetStateAction<PostDraft>>;
  activePost: PostRecord | null;
  activeClient?: ClientOption;
  clients: ClientOption[] | undefined;
  clientsLoading: boolean;
  users?: UserOption[] | undefined;
  isPending: boolean;
  /** Resolves true once the change is stored. */
  savePost: (overridePayload?: Partial<PostDraft>) => Promise<boolean>;
  /** Unsaved edits or a half-typed comment: closing asks first. */
  isDirty?: boolean;
  /** Delete the post (the drawer asks for confirmation first). */
  onDelete: (id: string) => void;
  isDeleting?: boolean;
  /** Load a post again after the server refused an action because somebody changed it. */
  reloadPost?: (id: string) => void;
  newComment: string;
  setNewComment: (val: string) => void;
  /** Whether the viewer may edit every field. Defaults to the role check; the page passes its fuller rule. */
  canManage?: boolean;
}

export function ContentPostDrawer({
  panel,
  setPanel,
  draft,
  setDraft,
  activePost,
  activeClient,
  clients,
  clientsLoading,
  users,
  isPending,
  savePost,
  onDelete,
  isDeleting,
  reloadPost,
  newComment,
  setNewComment,
  isDirty,
  canManage: canManageProp,
}: ContentPostDrawerProps) {
  const { user } = useAuth();
  const confirmAction = useConfirm();
  const canManage = canManageProp ?? isManagerOrAdminRole(user);

  const setField: DraftSetField = (key, value) => {
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const openPostId = useRef<string | null>(null);
  openPostId.current = panel.mode === "edit" ? panel.post.id : null;
  // The post on screen now, for answers that arrive after the drawer was closed and opened again.
  const shownPost = useRef<PostRecord | null>(null);
  shownPost.current = activePost;

  const closePanel = () => setPanel({ mode: "closed" });

  return (
    <Sheet open={panel.mode !== "closed"} onOpenChange={(open) => { if (!open) closePanel(); }} unsavedChanges={Boolean(isDirty)}>
      <SheetContent className="w-full sm:max-w-2xl lg:max-w-3xl sm:w-[85vw] lg:w-[70vw] overflow-y-auto p-0" side="right">
        <div className="sticky top-0 z-10 bg-background/95 backdrop-blur-xs border-b border-border px-6 py-4 flex items-center justify-between">
          <SheetHeader className="text-left">
            <SheetTitle className="text-base font-bold flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" />
              {panel.mode === "create" ? "New Content Post" : canManage ? "Edit Content Post" : "Post Deliverables & Specifications"}
            </SheetTitle>
            {!canManage && (
              <p className="text-xs text-muted-foreground mt-0.5">
                Read-only post specifications • Upload deliverables & comments below
              </p>
            )}
          </SheetHeader>
          <div className="flex items-center gap-2">
            {panel.mode === "edit" && canManage && (
              <Button aria-label="Delete post"
                size="icon" variant="ghost" className="h-8 w-8 text-destructive hover:text-destructive"
                disabled={isDeleting}
                onClick={async () => {
                  if (panel.mode !== "edit" || !activePost) return;
                  const ok = await confirmAction({
                    title: `Delete post${activePost.title ? ` "${activePost.title}"` : ""}?`,
                    description: "This deletes the content post.",
                    confirmLabel: "Delete",
                  });
                  if (ok) onDelete(activePost.id);
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                if (draft.status === "ADMIN_APPROVED" && !canManage) {
                  toast.error("Content approval can only be done by a manager or administrator.");
                  return;
                }
                savePost();
              }}
              disabled={isPending}
              className="gap-1.5 font-semibold btn-micro-anim"
            >
              <Send className="h-3.5 w-3.5" />
              {isPending ? "Saving…" : panel.mode === "create" ? "Create Post" : canManage ? "Save Changes" : "Save Deliverables"}
            </Button>
          </div>
        </div>

        <div className="px-6 py-5 space-y-6">
          {panel.mode === "edit" && activePost && (
            <ClientFeedbackPanel
              activePost={activePost}
              activeClientName={activeClient?.companyName}
              draft={draft}
              setField={setField}
              canManage={canManage}
              savePost={savePost}
              closePanel={() => { if (openPostId.current === activePost.id) closePanel(); }}
              onConflict={() => reloadPost?.(activePost.id)}
            />
          )}

          {canManage && (
            <WriteWithAI
              context="content-post"
              onFill={(fields) => {
                if (fields.title) setField("title", fields.title);
                if (fields.caption) setField("caption", fields.caption);
                // Only values the form offers; anything else would make the post unsaveable.
                const platform = String(fields.platform ?? "").toUpperCase();
                const contentType = String(fields.contentType ?? "").toUpperCase();
                if (PLATFORM_OPTIONS.includes(platform)) setField("platform", platform);
                if (["POST", "REEL", "STORY", "CAROUSEL", "VIDEO", "SHORTS"].includes(contentType)) setField("contentType", contentType);
              }}
            />
          )}

          <BasicInfoSection draft={draft} setField={setField} canManage={canManage} clients={clients} clientsLoading={clientsLoading} post={panel.mode === "edit" ? activePost : null} />
          <AssignmentSection draft={draft} setField={setField} canManage={canManage} users={users} />
          <SchedulingSection draft={draft} setField={setField} canManage={canManage} mode={panel.mode} />
          <AssetsSection draft={draft} setField={setField} canManage={canManage} post={panel.mode === "edit" ? activePost : null} />
          <ExtrasSection draft={draft} setField={setField} canManage={canManage} post={panel.mode === "edit" ? activePost : null} />

          {panel.mode === "edit" && activePost && (
            <ActivityTimeline activePost={activePost} draft={draft} activeClientName={activeClient?.companyName} />
          )}

          {/* Phase 3: Delivery Truth, Creative Versioning, Final Upload & Publication Proof */}
          {panel.mode === "edit" && activePost && (
            <DeliveryLifecyclePanel
              key={activePost.id}
              post={activePost}
              onUpdated={(row) => {
                // The post may not be in the list on screen, so take the stored row; not after the drawer moved on,
                // and not when a late answer is older than what the form already shows.
                const stored = row as Partial<PostRecord> | undefined;
                if (stored && openPostId.current === activePost.id && (stored.version ?? 0) >= (shownPost.current?.version ?? 0)) setPanel({ mode: "edit", post: { ...activePost, ...stored } });
              }}
            />
          )}

          <CommentsSection
            postId={panel.mode === "edit" ? activePost?.id : undefined}
            users={users}
            canManage={canManage}
            draft={draft}
            setField={setField}
            newComment={newComment}
            setNewComment={setNewComment}
          />

          <div className="h-4" />
        </div>
      </SheetContent>
    </Sheet>
  );
}
