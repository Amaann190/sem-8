import type { PostRecord } from "../content-constants";
import type { UserOption } from "../drawer/types";

export type ContentView = "studio" | "list" | "calendar" | "grid";
export type StatusFilter = "ALL" | "PENDING" | "APPROVED" | "PUBLISHED" | "REVISION";

export interface ClientChoice {
  id: string;
  companyName: string;
}

/** A post row as the list endpoint returns it (the shared record type already covers every field the screens read). */
export type ContentPostRow = PostRecord;

export interface LightboxItem {
  id?: string;
  url: string;
  filename?: string;
  title?: string;
}

export interface LightboxState {
  open: boolean;
  items: LightboxItem[];
  title?: string;
  subtitle?: string;
  post?: ContentPostRow;
}

export type { UserOption };

/** Label shown for a post: its title, plus the client's name when several clients are mixed on screen. */
export function postDisplayLabel(
  base: string,
  clientName: string | null | undefined,
  singleClientView: boolean,
): string {
  if (singleClientView || !clientName) return base;
  return base.toLowerCase().includes(`(${clientName.toLowerCase()})`) ? base : `${base} (${clientName})`;
}
