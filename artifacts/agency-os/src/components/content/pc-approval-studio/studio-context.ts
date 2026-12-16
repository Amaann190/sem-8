import { createContext, useContext } from "react";
import type { ParsedMedia } from "./media";
import type { RevisionDraft } from "./use-revision-draft";
import type { StudioActions } from "./use-studio-actions";
import type { StudioApi } from "./use-studio-api";
import type { StudioPlayer } from "./use-studio-player";
import type { CenterMode, ClientOption, PostRecord, UserOption } from "./types";

export interface StudioGridState {
  gridPage: number;
  setGridPage: (updater: number | ((prev: number) => number)) => void;
  deviceFrame: "PHONE" | "CANVAS";
  setDeviceFrame: (v: "PHONE" | "CANVAS") => void;
  showSafeZones: boolean;
  setShowSafeZones: (v: boolean) => void;
}

/** Everything the studio's panels share. Built once in `PCApprovalStudio`. */
export interface StudioContextValue {
  posts: PostRecord[];
  clients: ClientOption[];
  users: UserOption[];
  isManagerOrAdmin: boolean;
  activePost: PostRecord | null;
  onRefresh: () => void;
  onOpenEdit: (post: PostRecord) => void;
  setSelectedPostId: (id: string) => void;
  /** Select a post from the grid; clears any filter that would hide it. */
  selectFromGrid: (post: PostRecord) => void;
  centerMode: CenterMode;
  setCenterMode: (mode: CenterMode) => void;
  openScriptTemplate: () => void;
  openTeleprompter: () => void;
  /** An approval-style write is in flight. */
  isSubmitting: boolean;
  isUploadingMedia: boolean;
  player: StudioPlayer;
  draft: RevisionDraft;
  actions: StudioActions;
  api: StudioApi;
  media: {
    primaryMediaUrl: string;
    parsedMedia: ParsedMedia;
    isVideo: boolean;
    carouselSlides: string[];
  };
  externalAssetUrl: string;
  setExternalAssetUrl: (v: string) => void;
  grid: StudioGridState;
}

export const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error("useStudio must be used inside <PCApprovalStudio>");
  return ctx;
}
