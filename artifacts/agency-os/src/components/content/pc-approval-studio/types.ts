import type { PostRecord } from "../content-constants";

export type { PostRecord };

export interface UserOption {
  id: string;
  name: string;
  systemRole?: string;
  department?: string;
}

export interface ClientOption {
  id: string;
  companyName: string;
}

export interface StudioProps {
  posts: PostRecord[];
  clients: ClientOption[];
  users?: UserOption[];
  onRefresh: () => void;
  onOpenEdit: (post: PostRecord) => void;
}

export type CenterMode = "PLAYER" | "COMPARE" | "BRIEF" | "SHOTS" | "GRID";

export type RoleField = "ideationAssignedTo" | "videographerId" | "editorId";

export type RevisionTarget = "EDITOR" | "VIDEOGRAPHER" | "STRATEGIST";

/** A timeline note on a post (the API stores them as untyped JSON). */
export interface PostComment {
  id?: string;
  comment?: string;
  text?: string;
  timestampSec?: number | null;
  frameCoordX?: number | null;
  frameCoordY?: number | null;
  createdAt?: string;
}

export interface ScriptScene {
  id?: string;
  sceneNo?: number;
  timecode?: string;
  visualDirection?: string;
  spokenAudio?: string;
  onScreenText?: string;
}

export interface ShotItem {
  id?: string;
  shotNumber?: number;
  framing?: string;
  cameraMovement?: string;
  description?: string;
  lightingAudioNote?: string;
  isCaptured?: boolean;
  bestTakeNote?: string;
}

export interface AssetVersion {
  version?: number;
  url?: string;
}

export interface ReferenceLink {
  url?: string;
  title?: string;
}

export interface Pin {
  x: number;
  y: number;
  timeSec: number;
}

export function asList<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export const commentsOf = (post: PostRecord | null | undefined) => asList<PostComment>(post?.comments);
export const scenesOf = (post: PostRecord | null | undefined) => asList<ScriptScene>(post?.scriptScenes);
export const shotsOf = (post: PostRecord | null | undefined) => asList<ShotItem>(post?.shotList);
export const versionsOf = (post: PostRecord | null | undefined) => asList<AssetVersion>(post?.assetVersions);
export const referenceLinksOf = (post: PostRecord | null | undefined) => asList<ReferenceLink>(post?.referenceLinks);

/** Stable identity of a shot even when the stored JSON has no `id`. */
export const shotKey = (shot: ShotItem, index: number) => shot.id ?? `idx-${index}`;
