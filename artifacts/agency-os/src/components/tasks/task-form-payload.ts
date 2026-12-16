/**
 * Turns the task edit forms into update requests that carry ONLY the fields the user changed.
 *
 * Why: sending every field made the server see a "deadline change" on every save (it re-notified the assignee
 * and moved the date), wiped fields the form did not show, and re-sent stale values for fields another user had
 * changed in the meantime. The baseline is the task as it was when the dialog opened.
 */
import type { TaskInput } from "@workspace/api-client-react";
import { isCompletedTask } from "./task-constants";
import { dateFieldPatch, dayInputToISO } from "./task-dates";
import type { TaskRow } from "./task-types";

export type TaskPatch = Partial<TaskInput>;

/** Anything with a `get(name)` (a `FormData`). */
export type FormValues = { get(name: string): FormDataEntryValue | null };

const TEXT_FIELDS = ["description", "objective", "requirements", "deliverables", "notes", "assignmentNote"] as const;
const NONE_VALUES = new Set(["", "none", "unassigned"]);

/** A select value that means "no value" becomes null. */
export function idOrNull(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  return NONE_VALUES.has(s) ? null : s;
}

function text(form: FormValues, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

export function parseIdList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sb = [...b].sort();
  return [...a].sort().every((v, i) => v === sb[i]);
}

export function hasChanges(patch: object): boolean {
  return Object.keys(patch).length > 0;
}

export interface BuildPatchOptions {
  /** Managers may set DONE; everyone else's DONE becomes IN_REVIEW. */
  canMarkDone: boolean;
}

/** The status to send, or undefined when it did not change. A completed task stays completed. */
export function statusPatch(baseStatus: string | null | undefined, wanted: string, canMarkDone: boolean): string | undefined {
  const wasDone = isCompletedTask(baseStatus);
  let next = wanted || baseStatus || "TODO";
  if (isCompletedTask(next)) {
    if (wasDone) return undefined;
    if (!canMarkDone) next = "IN_REVIEW";
    else next = "DONE";
  }
  return next === baseStatus ? undefined : next;
}

/** Admin "Edit" and "Modify & Approve" forms. */
export function buildTaskPatch(base: TaskRow, form: FormValues, opts: BuildPatchOptions): TaskPatch {
  const patch: TaskPatch = {};

  const title = text(form, "title").trim() || base.title;
  if (title !== base.title) patch.title = title;

  for (const key of TEXT_FIELDS) {
    const value = text(form, key);
    if (value !== (base[key] ?? "")) patch[key] = value;
  }

  const priority = text(form, "priority") || base.priority || "MEDIUM";
  if (priority !== base.priority) patch.priority = priority;

  const status = statusPatch(base.status, text(form, "status"), opts.canMarkDone);
  if (status !== undefined) patch.status = status;

  const projectId = idOrNull(form.get("projectId"));
  if (projectId !== (base.projectId ?? null)) patch.projectId = projectId;
  const subprojectId = idOrNull(form.get("subprojectId"));
  if (subprojectId !== (base.subprojectId ?? null)) patch.subprojectId = subprojectId;
  const assigneeId = idOrNull(form.get("assigneeId"));
  if (assigneeId !== (base.assigneeId ?? null)) patch.assigneeId = assigneeId;

  const coAssignees = parseIdList(form.get("coAssignees"));
  if (!sameIds(coAssignees, base.coAssignees ?? [])) patch.coAssignees = coAssignees;

  const startDate = dateFieldPatch(base.startDate, text(form, "startDate"));
  if (startDate !== undefined) patch.startDate = startDate;
  const dueDate = dateFieldPatch(base.dueDate, text(form, "dueDate"));
  if (dueDate !== undefined) patch.dueDate = dueDate;

  return patch;
}

/** Employee edit of their own pending request: title, description, priority, due date and (when allowed) project. */
export function buildRequestPatch(base: TaskRow, form: FormValues, canEditProject: boolean): TaskPatch {
  const patch: TaskPatch = {};
  const title = text(form, "title").trim();
  if (title && title !== base.title) patch.title = title;
  const description = text(form, "description");
  if (description !== (base.description ?? "")) patch.description = description;
  const priority = text(form, "priority") || base.priority || "MEDIUM";
  if (priority !== base.priority) patch.priority = priority;
  if (canEditProject) {
    const projectId = idOrNull(form.get("projectId"));
    if (projectId !== (base.projectId ?? null)) patch.projectId = projectId;
  }
  const dueDate = dateFieldPatch(base.dueDate, text(form, "dueDate"));
  if (dueDate !== undefined) patch.dueDate = dueDate;
  return patch;
}

/** Employee "Edit approved task": description, status and the deliverables link (an empty link clears it). */
export function buildProgressPatch(
  base: TaskRow,
  next: { description: string; status: string; deliverables: string },
): TaskPatch {
  const patch: TaskPatch = {};
  if (next.description !== (base.description ?? "")) patch.description = next.description;
  const status = statusPatch(base.status, next.status, false);
  if (status !== undefined) patch.status = status;
  if (next.deliverables !== (base.deliverables ?? "")) patch.deliverables = next.deliverables;
  return patch;
}

/** The create form: blank ids and dates are left out, a picked day is sent as a full ISO value. */
export function normalizeCreateInput(data: Record<string, unknown>, coAssignees?: string[]): TaskInput {
  const out: Record<string, unknown> = { ...data };
  for (const key of ["projectId", "subprojectId", "assigneeId"]) {
    const v = idOrNull(out[key]);
    if (v === null) delete out[key];
    else out[key] = v;
  }
  for (const key of ["startDate", "dueDate"]) {
    const iso = dayInputToISO(typeof out[key] === "string" ? (out[key] as string) : null);
    if (iso === null) delete out[key];
    else out[key] = iso;
  }
  if (coAssignees) out.coAssignees = coAssignees;
  return out as unknown as TaskInput;
}
