import { db } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  projectsTable,
  shootsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { and, eq, ne } from "drizzle-orm";

const GRAPHIC_DESIGNER_NAMES = ["designer 1"];

const PRIMARY_VIDEO_EDITORS = [
  "editor 1",
  "editor 2",
  "editor 3",
];

const SHOOT_CAPABLE_VIDEO_EDITORS = ["shoot editor 1", "shoot editor 2"];

export function computeThreeDaysPrior(scheduledAt: string): string {
  const datePart = String(scheduledAt || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    return new Date().toISOString().slice(0, 10);
  }
  const base = new Date(`${datePart}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() - 3);
  const dueStr = base.toISOString().slice(0, 10);
  const todayStr = new Date().toISOString().slice(0, 10);
  return dueStr < todayStr ? todayStr : dueStr;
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

interface RosterContext {
  graphicDesigner: { id: string; name: string } | null;
  videoEditors: Array<{
    id: string;
    name: string;
    isShootCapable: boolean;
    basePenalty: number;
  }>;
  videoLoadByUserId: Map<string, number>;
  shoots: Array<{
    shootDate: string;
    crewAssignees: string[];
  }>;
}

function normalizeName(name: string | null | undefined): string {
  return String(name || "")
    .trim()
    .toLowerCase();
}

async function loadRosterContext(monthPrefix?: string): Promise<RosterContext> {
  const users = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      systemRole: usersTable.systemRole,
      isActive: usersTable.isActive,
    })
    .from(usersTable)
    .where(eq(usersTable.isActive, true));

  const graphicDesigner =
    users.find((u) => GRAPHIC_DESIGNER_NAMES.includes(normalizeName(u.name))) ||
    users.find((u) => normalizeName(u.name).includes("designer 1")) ||
    null;

  const videoEditors: RosterContext["videoEditors"] = [];
  for (const u of users) {
    if (String(u.systemRole || "").toUpperCase() === "SUPER_ADMIN") continue;
    const norm = normalizeName(u.name);
    if (PRIMARY_VIDEO_EDITORS.includes(norm)) {
      videoEditors.push({
        id: u.id,
        name: u.name,
        isShootCapable: false,
        basePenalty: 0,
      });
    } else if (SHOOT_CAPABLE_VIDEO_EDITORS.includes(norm)) {
      videoEditors.push({
        id: u.id,
        name: u.name,
        isShootCapable: true,
        basePenalty: 2,
      });
    }
  }

  const allPosts = await db
    .select({
      id: contentPostsTable.id,
      title: contentPostsTable.title,
      contentType: contentPostsTable.contentType,
      scheduledAt: contentPostsTable.scheduledAt,
      assigneeId: contentPostsTable.assigneeId,
    })
    .from(contentPostsTable);

  const videoLoadByUserId = new Map<string, number>();
  for (const ed of videoEditors) {
    videoLoadByUserId.set(ed.id, 0);
  }

  for (const p of allPosts) {
    if (!p.assigneeId) continue;
    if (
      monthPrefix &&
      p.scheduledAt &&
      !String(p.scheduledAt).startsWith(monthPrefix)
    ) {
      continue;
    }
    if (isVideoPost(p) && videoLoadByUserId.has(p.assigneeId)) {
      videoLoadByUserId.set(
        p.assigneeId,
        (videoLoadByUserId.get(p.assigneeId) || 0) + 1,
      );
    }
  }

  const shootsRaw = await db
    .select({
      shootDate: shootsTable.shootDate,
      status: shootsTable.status,
      crewAssignees: shootsTable.crewAssignees,
    })
    .from(shootsTable)
    .where(ne(shootsTable.status, "CANCELLED"));

  const shoots = shootsRaw.map((s) => ({
    shootDate: String(s.shootDate || "").slice(0, 10),
    crewAssignees: Array.isArray(s.crewAssignees)
      ? s.crewAssignees.map((c) => String(c))
      : [],
  }));

  return {
    graphicDesigner: graphicDesigner
      ? { id: graphicDesigner.id, name: graphicDesigner.name }
      : null,
    videoEditors,
    videoLoadByUserId,
    shoots,
  };
}

function isEditorBusyOnShoot(
  editor: { id: string; name: string },
  shoots: RosterContext["shoots"],
  windowStart: string,
  windowEnd: string,
): boolean {
  if (!windowStart || !windowEnd) return false;
  const editorNorm = normalizeName(editor.name);
  return shoots.some((s) => {
    if (!s.shootDate) return false;
    if (s.shootDate < windowStart || s.shootDate > windowEnd) return false;
    return s.crewAssignees.some((crew) => {
      const c = String(crew).trim();
      return c === editor.id || normalizeName(c) === editorNorm;
    });
  });
}

function selectAssigneeFromContext(
  ctx: RosterContext,
  params: {
    contentType?: string | null;
    title?: string | null;
    scheduledAt?: string | null;
    taskDueDate?: string | null;
  },
): { id: string; name: string; type: "VIDEO" | "GRAPHIC" } | null {
  if (!isVideoPost(params)) {
    if (!ctx.graphicDesigner) return null;
    return {
      id: ctx.graphicDesigner.id,
      name: ctx.graphicDesigner.name,
      type: "GRAPHIC",
    };
  }

  if (ctx.videoEditors.length === 0) return null;

  const windowEnd = String(params.scheduledAt || "").slice(0, 10);
  const windowStart = String(
    params.taskDueDate ||
      (windowEnd ? computeThreeDaysPrior(windowEnd) : ""),
  ).slice(0, 10);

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
    return a.name.localeCompare(b.name);
  });

  const chosen = eligible[0];
  ctx.videoLoadByUserId.set(
    chosen.id,
    (ctx.videoLoadByUserId.get(chosen.id) || 0) + 1,
  );
  return { id: chosen.id, name: chosen.name, type: "VIDEO" };
}

export async function pickContentCalendarAssignee(params: {
  contentType?: string | null;
  title?: string | null;
  scheduledAt?: string | null;
  taskDueDate?: string | null;
}): Promise<string | null> {
  const monthPrefix = params.scheduledAt
    ? String(params.scheduledAt).slice(0, 7)
    : undefined;
  const ctx = await loadRosterContext(monthPrefix);
  const picked = selectAssigneeFromContext(ctx, params);
  return picked ? picked.id : null;
}

export async function autoAssignMonthContentPosts(params: {
  month?: string;
  clientId?: string;
  actorId?: string;
}): Promise<{
  assignedCount: number;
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
  const ctx = await loadRosterContext(monthPrefix);

  const conditions = [];
  if (params.clientId) {
    conditions.push(eq(contentPostsTable.clientId, params.clientId));
  }

  const posts =
    conditions.length > 0
      ? await db
          .select()
          .from(contentPostsTable)
          .where(and(...conditions))
      : await db.select().from(contentPostsTable);

  const targets = posts.filter((p) => {
    const statusUpper = String(p.status || "").toUpperCase();
    if (["PUBLISHED", "POSTED", "COMPLETED"].includes(statusUpper)) {
      return false;
    }
    const unassigned = !p.assigneeId || p.assigneeId === "UNASSIGNED";
    const mismatchedReelOnDesigner =
      Boolean(ctx.graphicDesigner) &&
      p.assigneeId === ctx.graphicDesigner!.id &&
      isVideoPost(p);

    if (!unassigned && !mismatchedReelOnDesigner) return false;
    if (
      monthPrefix &&
      p.scheduledAt &&
      !String(p.scheduledAt).startsWith(monthPrefix)
    ) {
      return false;
    }
    return true;
  });

  const projectByClient = new Map<string, string | null>();
  const clientNameById = new Map<string, string>();
  const clientRows = await db
    .select({ id: clientsTable.id, companyName: clientsTable.companyName })
    .from(clientsTable);
  for (const c of clientRows) {
    if (c.companyName) clientNameById.set(c.id, c.companyName);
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
    const dueStr =
      post.taskDueDate ||
      (post.scheduledAt ? computeThreeDaysPrior(post.scheduledAt) : null);

    const chosen = selectAssigneeFromContext(ctx, {
      contentType: post.contentType,
      title: post.title,
      scheduledAt: post.scheduledAt,
      taskDueDate: dueStr,
    });
    if (!chosen) continue;

    let linkedTaskId = post.linkedTaskId || null;
    if (!linkedTaskId) {
      let projectId: string | null = null;
      if (post.clientId) {
        if (projectByClient.has(post.clientId)) {
          projectId = projectByClient.get(post.clientId) || null;
        } else {
          const [proj] = await db
            .select({ id: projectsTable.id })
            .from(projectsTable)
            .where(eq(projectsTable.clientId, post.clientId))
            .limit(1);
          projectId = proj?.id || null;
          projectByClient.set(post.clientId, projectId);
        }
      }

      const clientName = post.clientId ? clientNameById.get(post.clientId) : undefined;
      const taskTitle = clientName
        ? `[Content - ${clientName}] ${post.title || "Social Media Post"}`
        : `[Content] ${post.title || "Social Media Post"}`;

      const [task] = await db
        .insert(tasksTable)
        .values({
          title: taskTitle,
          projectId,
          assigneeId: chosen.id,
          dueDate: dueStr
            ? new Date(`${dueStr}T00:00:00Z`)
            : post.scheduledAt
              ? new Date(post.scheduledAt)
              : new Date(Date.now() + 5 * 86400000),
          status: "TODO",
          priority: "MEDIUM",
          approvalStatus: "APPROVED",
          description: `Auto-assigned content deliverable (${post.contentType || "POST"}). Scheduled post date: ${post.scheduledAt || "TBD"}.`,
          createdBy: params.actorId || chosen.id,
        })
        .returning({ id: tasksTable.id });

      if (task) {
        linkedTaskId = task.id;
      }
    } else {
      await db
        .update(tasksTable)
        .set({
          assigneeId: chosen.id,
          ...(dueStr ? { dueDate: new Date(`${dueStr}T00:00:00Z`) } : {}),
          approvalStatus: "APPROVED",
        })
        .where(eq(tasksTable.id, linkedTaskId));
    }

    await db
      .update(contentPostsTable)
      .set({
        assigneeId: chosen.id,
        taskDueDate: dueStr,
        currentOwnerId: post.currentOwnerId || chosen.id,
        linkedTaskId,
      })
      .where(eq(contentPostsTable.id, post.id));

    assignments.push({
      postId: post.id,
      title: post.title,
      assigneeId: chosen.id,
      assigneeName: chosen.name,
      taskDueDate: dueStr,
      type: chosen.type,
    });
  }

  return {
    assignedCount: assignments.length,
    assignments,
  };
}
