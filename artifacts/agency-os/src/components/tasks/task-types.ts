import type { Task, User } from "@workspace/api-client-react";

export interface TaskAttachmentItem {
  id: string;
  filename: string;
  url: string;
  createdAt?: string;
}

/** A row of `GET /api/tasks`: the generated `Task` plus the joined fields the list route adds. */
export interface TaskRow extends Task {
  clientName?: string | null;
  attachments?: TaskAttachmentItem[] | null;
  /** Not sent by the list route yet; used only as a sort tie-breaker when present. */
  createdAt?: string | null;
  createdBy?: string | null;
}

/** A user as the task screens need it (the list route may add `role` / `department`). */
export type TaskUser = User & { role?: string | null };

export interface SubprojectItem {
  id: string;
  projectId: string;
  projectName?: string | null;
  name: string;
  status?: string | null;
}

export interface ProjectOption {
  id: string;
  name: string;
}

export interface LightboxItem {
  id?: string;
  url: string;
  filename?: string;
}

export interface LightboxState {
  open: boolean;
  items: LightboxItem[];
  title?: string;
  subtitle?: string;
  task?: TaskRow;
}

/** Tabs of the admin task workspace. */
export type AdminViewTab = "board" | "pending" | "team-workload" | "requests";
export type TeamTaskFilter = "TODAY" | "PENDING" | "OVERDUE" | "MEMBERS";
