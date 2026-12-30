import { db } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  projectsTable,
  shootsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { and, asc, between, eq, inArray, isNull, like, ne, notInArray, or, sql } from "drizzle-orm";
import { findPostForUpdate, updatePost, type ContentPost } from "../lib/contentMoves";
import { APPROVED_STATUSES, taskStatusForPost } from "../lib/contentStages";
import { addDays, todayIST } from "../lib/ist";

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Roster (review 5.2-11): nobody is picked by a hard-coded display name any more.
 *
 * Each pool comes from the database and can be pinned by configuration:
 *  - graphic designers: active users whose role/system role is DESIGNER or GRAPHIC_DESIGNER, or whose department
 *    contains "design"; override with `CONTENT_ROSTER_DESIGNER_IDS` (comma separated user ids).
 *  - video editors: role/system role EDITOR, VIDEO_EDITOR or SHOOT_EDITOR, or a department containing "edit" or
 *    "video"; override with `CONTENT_ROSTER_EDITOR_IDS`.
 *  - shoot-capable editors (also work on shoots, so they are skipped on days they are on a crew and carry a small
 *    base penalty): role SHOOT_EDITOR or VIDEOGRAPHER; override with `CONTENT_ROSTER_SHOOT_EDITOR_IDS`.
 * SUPER_ADMIN accounts never take part.
 */
const SHOOT_CAPABLE_PENALTY = 2;
const DESIGNER_ROLE_KEYS = new Set(["DESIGNER", "GRAPHIC_DESIGNER"]);
const EDITOR_ROLE_KEYS = new Set(["EDITOR", "VIDEO_EDITOR", "SHOOT_EDITOR"]);
const SHOOT_EDITOR_ROLE_KEYS = new Set(["SHOOT_EDITOR", "VIDEOGRAPHER"]);

function roleKey(v: string | null | undefined): string {
  return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function envIds(name: string): Set<string> | null {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return null;
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

/** Posts with no explicit due date are due three days before they go live, never earlier than today (IST). */
export function computeThreeDaysPrior(scheduledAt: string): string {
  const today = todayIST();
  const datePart = String(scheduledAt || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return today;
  const dueStr = addDays(datePart, -3);
  return dueStr < today ? today : dueStr;
}

export function isVideoPost(post: {
  contentType?: string | null;
  title?: string | null;
}): boolean {
  const ct = String(post.contentType || "")
    .trim()
    .toUpperCase();
  const title = String(post.title || "").trim();
  return (
    ["REEL", "VIDEO", "SHORTS"].includes(ct) || /^R\d+\b/i.test(title)
  );
}

interface RosterPerson {
  id: string;
  name: string;
}

interface RosterContext {
  graphicDesigners: RosterPerson[];
  graphicLoadByUserId: Map<string, number>;
  videoEditors: Array<RosterPerson & { isShootCapable: boolean; basePenalty: number }>;
  videoLoadByUserId: Map<string, number>;
  /** Non-cancelled shoots in the date window the caller asked for; crew entries are user ids. */
  shoots: Array<{ shootDate: string; crewUserIds: string[] }>;
}

async function loadRoster(exec: DbOrTx, monthPrefix?: string): Promise<Omit<RosterContext, "shoots">> {
  const users = await exec
    .select({
      id: usersTable.id,
      name: usersTable.name,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      department: usersTable.department,
    })
    .from(usersTable)
    .where(and(eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));

  const designerIds = envIds("CONTENT_ROSTER_DESIGNER_IDS");
  const editorIds = envIds("CONTENT_ROSTER_EDITOR_IDS");
  const shootEditorIds = envIds("CONTENT_ROSTER_SHOOT_EDITOR_IDS");

  const graphicDesigners: RosterPerson[] = [];
  const videoEditors: RosterContext["videoEditors"] = [];
  for (const u of users) {
    if (roleKey(u.systemRole) === "SUPER_ADMIN") continue;
    const keys = [roleKey(u.role), roleKey(u.systemRole)];
    const dept = String(u.department || "").toLowerCase();

    const isDesigner = designerIds
      ? designerIds.has(u.id)
      : keys.some((k) => DESIGNER_ROLE_KEYS.has(k)) || dept.includes("design");
    const isShootEditor = shootEditorIds ? shootEditorIds.has(u.id) : keys.some((k) => SHOOT_EDITOR_ROLE_KEYS.has(k));
    const isEditor = editorIds
      ? editorIds.has(u.id) || isShootEditor
      : keys.some((k) => EDITOR_ROLE_KEYS.has(k)) || isShootEditor || dept.includes("edit") || dept.includes("video");

    if (isDesigner && !isEditor) graphicDesigners.push({ id: u.id, name: u.name });
    if (isEditor) {
      videoEditors.push({
        id: u.id,
        name: u.name,
        isShootCapable: isShootEditor,
        basePenalty: isShootEditor ? SHOOT_CAPABLE_PENALTY : 0,
      });
    }
  }

  // Current load, only for the people in the roster (never the whole content table).
  const rosterIds = [...graphicDesigners.map((d) => d.id), ...videoEditors.map((e) => e.id)];
  const videoLoadByUserId = new Map<string, number>(videoEditors.map((e) => [e.id, 0]));
  const graphicLoadByUserId = new Map<string, number>(graphicDesigners.map((d) => [d.id, 0]));
  if (rosterIds.length > 0) {
    const conds = [inArray(contentPostsTable.assigneeId, rosterIds)];
    if (monthPrefix) conds.push(or(isNull(contentPostsTable.scheduledAt), like(contentPostsTable.scheduledAt, `${monthPrefix}%`))!);
    const loaded = await exec
      .select({
        title: contentPostsTable.title,
        contentType: contentPostsTable.contentType,
        assigneeId: contentPostsTable.assigneeId,
      })
      .from(contentPostsTable)
      .where(and(...conds));
    for (const p of loaded) {
      if (!p.assigneeId) continue;
      if (isVideoPost(p)) {
        if (videoLoadByUserId.has(p.assigneeId)) videoLoadByUserId.set(p.assigneeId, (videoLoadByUserId.get(p.assigneeId) || 0) + 1);
      } else if (graphicLoadByUserId.has(p.assigneeId)) {
        graphicLoadByUserId.set(p.assigneeId, (graphicLoadByUserId.get(p.assigneeId) || 0) + 1);
      }
    }
  }

  return { graphicDesigners, graphicLoadByUserId, videoEditors, videoLoadByUserId };
}

/** Live shoots between two dates (inclusive). Crew entries are `{ userId, ... }` objects; old rows may hold bare ids. */
async function loadShoots(exec: DbOrTx, from: string, to: string): Promise<RosterContext["shoots"]> {
  if (!from || !to) return [];
  const rows = await exec
    .select({ shootDate: shootsTable.shootDate, crewAssignees: shootsTable.crewAssignees })
    .from(shootsTable)
    .where(and(ne(shootsTable.status, "CANCELLED"), between(shootsTable.shootDate, from, to)));
  return rows.map((s) => ({
    shootDate: String(s.shootDate || "").slice(0, 10),
    crewUserIds: (Array.isArray(s.crewAssignees) ? (s.crewAssignees as unknown[]) : []).flatMap((c) => {
      const id = typeof c === "string" ? c : (c as { userId?: unknown } | null)?.userId;
      return typeof id === "string" && id ? [id] : [];
    }),
  }));
}

function isEditorBusyOnShoot(
  editor: { id: string },
  shoots: RosterContext["shoots"],
  windowStart: string,
  windowEnd: string,
): boolean {
  if (!windowStart || !windowEnd) return false;
  return shoots.some(
    (s) => s.shootDate && s.shootDate >= windowStart && s.shootDate <= windowEnd && s.crewUserIds.includes(editor.id),
  );
}

type Picked = { id: string; name: string; type: "VIDEO" | "GRAPHIC" };

function selectAssigneeFromContext(
  ctx: RosterContext,
  params: {
    contentType?: string | null;
    title?: string | null;
    scheduledAt?: string | null;
    taskDueDate?: string | null;
  },
): Picked | null {
  if (!isVideoPost(params)) {
    if (ctx.graphicDesigners.length === 0) return null;
    const sorted = [...ctx.graphicDesigners].sort((a, b) => {
      const la = ctx.graphicLoadByUserId.get(a.id) || 0;
      const lb = ctx.graphicLoadByUserId.get(b.id) || 0;
      return la !== lb ? la - lb : a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });
    const chosen = sorted[0];
    ctx.graphicLoadByUserId.set(chosen.id, (ctx.graphicLoadByUserId.get(chosen.id) || 0) + 1);
    return { id: chosen.id, name: chosen.name, type: "GRAPHIC" };
  }

  if (ctx.videoEditors.length === 0) return null;

  const windowEnd = String(params.scheduledAt || "").slice(0, 10);
  const windowStart = String(params.taskDueDate || (windowEnd ? computeThreeDaysPrior(windowEnd) : "")).slice(0, 10);

  let eligible = ctx.videoEditors.filter((ed) => {
    if (!ed.isShootCapable) return true;
    return !isEditorBusyOnShoot(ed, ctx.shoots, windowStart, windowEnd);
  });

  if (eligible.length === 0) {
    eligible = [...ctx.videoEditors];
  }

  eligible.sort((a, b) => {
    const scoreA = (ctx.videoLoadByUserId.get(a.id) || 0) + a.basePenalty;
    const scoreB = (ctx.videoLoadByUserId.get(b.id) || 0) + b.basePenalty;
    if (scoreA !== scoreB) return scoreA - scoreB;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  const chosen = eligible[0];
  ctx.videoLoadByUserId.set(chosen.id, (ctx.videoLoadByUserId.get(chosen.id) || 0) + 1);
  return { id: chosen.id, name: chosen.name, type: "VIDEO" };
}

export async function pickContentCalendarAssignee(params: {
  contentType?: string | null;
  title?: string | null;
  scheduledAt?: string | null;
  taskDueDate?: string | null;
}): Promise<string | null> {
  const monthPrefix = params.scheduledAt ? String(params.scheduledAt).slice(0, 7) : undefined;
  const roster = await loadRoster(db, monthPrefix);
  const windowEnd = String(params.scheduledAt || "").slice(0, 10);
  const windowStart = String(params.taskDueDate || (windowEnd ? computeThreeDaysPrior(windowEnd) : "")).slice(0, 10);
  const shoots = isVideoPost(params) ? await loadShoots(db, windowStart, windowEnd) : [];
  const picked = selectAssigneeFromContext({ ...roster, shoots }, params);
  return picked ? picked.id : null;
}

const CLOSED_PROJECT_STATUSES = ["COMPLETED", "CANCELLED", "ARCHIVED"];
const DONE_POST_STATUSES = ["PUBLISHED", "POSTED", "COMPLETED"];

export async function autoAssignMonthContentPosts(params: {
  month?: string;
  clientId?: string;
  actorId?: string;
}): Promise<{
  assignedCount: number;
  /** Posts that needed an assignee but had nobody of the right role to give them to. */
  skippedCount: number;
  assignments: Array<{
    postId: string;
    title: string;
    assigneeId: string;
    assigneeName: string;
    taskDueDate: string | null;
    type: "VIDEO" | "GRAPHIC";
  }>;
}> {
  const monthPrefix = params.month ? String(params.month).slice(0, 7) : undefined;

  // One transaction for the whole run, serialised by an advisory lock: a double click (or two managers) cannot
  // assign the same posts twice, and a failure half way leaves nothing behind.
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('content_auto_assign'))`);

    const roster = await loadRoster(tx, monthPrefix);
    const designerIds = roster.graphicDesigners.map((d) => d.id);

    // Only candidate rows are read: not finished, scheduled in the month (or undated), and unassigned or a reel
    // that landed on a designer.
    const conditions = [
      notInArray(sql`upper(coalesce(${contentPostsTable.status}, ''))`, [...DONE_POST_STATUSES, "CANCELLED"]),
      or(
        isNull(contentPostsTable.assigneeId),
        eq(contentPostsTable.assigneeId, "UNASSIGNED"),
        designerIds.length > 0 ? inArray(contentPostsTable.assigneeId, designerIds) : sql`false`,
      )!,
    ];
    if (params.clientId) conditions.push(eq(contentPostsTable.clientId, params.clientId));
    if (monthPrefix) conditions.push(or(isNull(contentPostsTable.scheduledAt), like(contentPostsTable.scheduledAt, `${monthPrefix}%`))!);

    const candidates = await tx
      .select()
      .from(contentPostsTable)
      .where(and(...conditions))
      .orderBy(asc(contentPostsTable.scheduledAt), asc(contentPostsTable.id));

    const designerSet = new Set(designerIds);
    const needsAssignee = (p: ContentPost) => {
      const unassigned = !p.assigneeId || p.assigneeId === "UNASSIGNED";
      const mismatchedReelOnDesigner = !unassigned && designerSet.has(p.assigneeId as string) && isVideoPost(p);
      return unassigned || mismatchedReelOnDesigner;
    };
    // The list above was read without a lock, so somebody may have assigned, moved or approved a post since. Lock the
    // posts (in id order, like the batch approval, so the two cannot block each other), check them again and use them as
    // they are now.
    const lockedById = new Map<string, ContentPost>();
    for (const id of candidates.filter(needsAssignee).map((p) => p.id).sort()) {
      const post = await findPostForUpdate(tx, id);
      if (
        post &&
        needsAssignee(post) &&
        ![...DONE_POST_STATUSES, "CANCELLED"].includes(String(post.status ?? "").toUpperCase()) &&
        (!params.clientId || post.clientId === params.clientId) &&
        (!monthPrefix || !post.scheduledAt || post.scheduledAt.startsWith(monthPrefix))
      ) {
        lockedById.set(id, post);
      }
    }
    const targets = candidates.flatMap((p): ContentPost | ContentPost[] => lockedById.get(p.id) ?? []);
    if (targets.length === 0) return { assignedCount: 0, skippedCount: 0, assignments: [] };

    // Due dates first, so the shoot window can be loaded with one query.
    const dueByPost = new Map<string, string | null>();
    let windowFrom = "";
    let windowTo = "";
    for (const post of targets) {
      const dueStr = post.taskDueDate || (post.scheduledAt ? computeThreeDaysPrior(post.scheduledAt) : null);
      dueByPost.set(post.id, dueStr);
      const end = String(post.scheduledAt || "").slice(0, 10);
      const start = String(dueStr || (end ? computeThreeDaysPrior(end) : "")).slice(0, 10);
      if (start && (!windowFrom || start < windowFrom)) windowFrom = start;
      if (end && (!windowTo || end > windowTo)) windowTo = end;
    }
    const shoots = await loadShoots(tx, windowFrom, windowTo);
    const ctx: RosterContext = { ...roster, shoots };

    // Clients and projects for the targets: one query each. The project is the oldest open one, deterministic.
    const clientIds = [...new Set(targets.map((p) => p.clientId).filter((id): id is string => Boolean(id)))];
    const clientNameById = new Map<string, string>();
    const projectByClient = new Map<string, string>();
    if (clientIds.length > 0) {
      const clientRows = await tx
        .select({ id: clientsTable.id, companyName: clientsTable.companyName })
        .from(clientsTable)
        .where(inArray(clientsTable.id, clientIds));
      for (const c of clientRows) if (c.companyName) clientNameById.set(c.id, c.companyName);

      const projectRows = await tx
        .select({ id: projectsTable.id, clientId: projectsTable.clientId, status: projectsTable.status })
        .from(projectsTable)
        .where(and(inArray(projectsTable.clientId, clientIds), isNull(projectsTable.deletedAt)))
        .orderBy(asc(projectsTable.createdAt), asc(projectsTable.id));
      const fallbackByClient = new Map<string, string>();
      for (const pr of projectRows) {
        if (!pr.clientId) continue;
        const closed = CLOSED_PROJECT_STATUSES.includes(String(pr.status || "").toUpperCase());
        if (closed) {
          if (!fallbackByClient.has(pr.clientId)) fallbackByClient.set(pr.clientId, pr.id);
        } else if (!projectByClient.has(pr.clientId)) {
          projectByClient.set(pr.clientId, pr.id);
        }
      }
      for (const [cid, pid] of fallbackByClient) if (!projectByClient.has(cid)) projectByClient.set(cid, pid);
    }

    const assignments: Array<{
      postId: string;
      title: string;
      assigneeId: string;
      assigneeName: string;
      taskDueDate: string | null;
      type: "VIDEO" | "GRAPHIC";
    }> = [];

    for (const post of targets) {
      const dueStr = dueByPost.get(post.id) ?? null;
      const chosen = selectAssigneeFromContext(ctx, {
        contentType: post.contentType,
        title: post.title,
        scheduledAt: post.scheduledAt,
        taskDueDate: dueStr,
      });
      if (!chosen) continue;

      let linkedTaskId = post.linkedTaskId || null;
      // An approved post has nothing left to produce, so it gets no new task.
      if (!linkedTaskId && !APPROVED_STATUSES.includes(post.status ?? "")) {
        const projectId = post.clientId ? projectByClient.get(post.clientId) ?? null : null;
        const clientName = post.clientId ? clientNameById.get(post.clientId) : undefined;
        const taskTitle = clientName
          ? `[Content - ${clientName}] ${post.title || "Social Media Post"}`
          : `[Content] ${post.title || "Social Media Post"}`;

        const [task] = await tx
          .insert(tasksTable)
          .values({
            title: taskTitle,
            projectId,
            assigneeId: chosen.id,
            dueDate: dueStr
              ? new Date(`${dueStr}T00:00:00Z`)
              : post.scheduledAt
                ? new Date(post.scheduledAt)
                : new Date(`${addDays(todayIST(), 5)}T00:00:00Z`),
            status: taskStatusForPost(post.status) ?? "TODO",
            priority: "MEDIUM",
            approvalStatus: "APPROVED",
            description: `Auto-assigned content deliverable (${post.contentType || "POST"}). Scheduled post date: ${post.scheduledAt || "TBD"}.`,
            createdBy: params.actorId || chosen.id,
          })
          .returning({ id: tasksTable.id });

        if (task) linkedTaskId = task.id;
      } else if (linkedTaskId) {
        await tx
          .update(tasksTable)
          .set({
            assigneeId: chosen.id,
            ...(dueStr ? { dueDate: new Date(`${dueStr}T00:00:00Z`) } : {}),
            approvalStatus: "APPROVED",
          })
          .where(eq(tasksTable.id, linkedTaskId));
      }

      await updatePost(
        tx,
        post,
        { assigneeId: chosen.id, taskDueDate: dueStr, currentOwnerId: post.currentOwnerId || chosen.id, linkedTaskId },
        params.actorId ?? null,
      );

      assignments.push({
        postId: post.id,
        title: post.title,
        assigneeId: chosen.id,
        assigneeName: chosen.name,
        taskDueDate: dueStr,
        type: chosen.type,
      });
    }

    return { assignedCount: assignments.length, skippedCount: targets.length - assignments.length, assignments };
  });
}
