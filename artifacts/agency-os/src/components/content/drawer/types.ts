import type { PostDraft } from "../content-constants";

/** Setter for one field of the post form draft. */
export type DraftSetField = <K extends keyof PostDraft>(key: K, value: PostDraft[K]) => void;

export interface UserOption {
  id: string;
  name: string;
  systemRole?: string | null;
  role?: string | null;
}

export interface ClientOption {
  id: string;
  companyName: string;
}
