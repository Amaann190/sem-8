/**
 * Edit-form state of one content post (pure, no React). Saving sends only what the user changed, so a form that was
 * opened a while ago never writes old values back over someone else's work, and a cleared field is sent as null.
 */
import { isNeedsRevision } from "./content-logic";
import type { PostDraft, PostRecord } from "./content-constants";

export function draftFromPost(post: PostRecord): PostDraft {
  return {
    title: post.title ?? "",
    platform: post.platform ?? "INSTAGRAM",
    contentType: post.contentType ?? "POST",
    status: post.status ?? "IDEA",
    caption: post.caption ?? "",
    scheduledAt: post.scheduledAt ?? "",
    shootDate: post.shootDate ?? "",
    taskDueDate: post.taskDueDate ?? "",
    clientId: post.clientId ?? "",
    assigneeId: post.assigneeId ?? "",
    publisherId: post.publisherId ?? "",
    assetsLink: post.assetsLink ?? "",
    format: post.format ?? "",
    needsRevision: isNeedsRevision(post.needsRevision),
    approvalStatus: post.approvalStatus ?? "PENDING",
    rejectionNote: post.rejectionNote ?? "",
    customProperties: post.customProperties ?? [],
    comments: post.comments ?? [],
    version: post.version,
  };
}

/** The PATCH shape of a draft. Comments have their own endpoints and are never part of a save. */
export function draftToPayload(draft: PostDraft): Record<string, unknown> {
  const person = (id: string) => (id && id !== "none" ? id : null);
  return {
    title: draft.title || null,
    platform: draft.platform,
    contentType: draft.contentType,
    status: draft.status,
    caption: draft.caption || null,
    scheduledAt: draft.scheduledAt || null,
    shootDate: draft.shootDate || null,
    taskDueDate: draft.taskDueDate || null,
    clientId: draft.clientId || null,
    assigneeId: person(draft.assigneeId),
    publisherId: person(draft.publisherId),
    assetsLink: draft.assetsLink || null,
    format: draft.format || null,
    needsRevision: String(isNeedsRevision(draft.needsRevision)),
    approvalStatus: draft.approvalStatus || "PENDING",
    customProperties: draft.customProperties ?? [],
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields the user changed, with the version they were changed from. Empty when nothing changed. */
export function changedPayload(baseline: PostDraft, draft: PostDraft): Record<string, unknown> {
  const before = draftToPayload(baseline);
  const changes = Object.fromEntries(Object.entries(draftToPayload(draft)).filter(([key, value]) => !same(value, before[key])));
  if (Object.keys(changes).length > 0 && baseline.version !== undefined) changes.version = baseline.version;
  return changes;
}

/** Newer server values replace the fields the user has not touched; their own edits stay. */
export function mergeDraft(draft: PostDraft, baseline: PostDraft, fresh: PostDraft): PostDraft {
  const next: Record<string, unknown> = { ...draft };
  for (const key of Object.keys(fresh) as (keyof PostDraft)[]) {
    if (same(draft[key], baseline[key])) next[key] = fresh[key];
  }
  return next as PostDraft;
}
