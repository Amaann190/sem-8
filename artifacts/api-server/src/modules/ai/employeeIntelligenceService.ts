import { db } from "@workspace/db";
import {
  aiEmployeeProfilesTable,
  contentPostsTable,
  leaveRequestsTable,
  taskEventsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { and, eq, gte, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { getAiSettings } from "./aiProvider";
import { logger } from "../../lib/logger";
import { istDate, todayIST } from "../../lib/ist";

/** Smallest evidence before a score is shown: below this the profile says "insufficient data" (review 5.2-27). */
const MIN_APPROVED_SAMPLES = 1;
const MIN_DEADLINE_SAMPLES = 1;

export interface CandidateMatch {
  userId: string;
  name: string;
  role: string;
  department: string;
  score: number;
  onLeave: boolean;
  activeAssignments: number;
  utilizationPct: number;
  /** null when there is not enough evidence (no approved work yet). */
  qualityScore: number | null;
  /** null when no finished task with a due date and a recorded completion exists. */
  deadlineReliabilityPct: number | null;
  /** false when quality and reliability both lack evidence (the score then rests on workload and fit only). */
  hasData: boolean;
  reasons: string[];
  evidence: {
    approvedSamplesCount: number;
    revisionRatePct: number;
    completedTasksCount: number;
  };
}

/** What a stored profile actually has evidence for. Old rows (before the flags existed) fall back to the counts. */
export function profileEvidence(prof: {
  approvedSamplesCount?: number | null;
  qualityScore?: number | null;
  deadlineReliabilityPct?: number | null;
  evidenceSummary?: unknown;
} | null | undefined): { hasQualityData: boolean; hasReliabilityData: boolean } {
  if (!prof) return { hasQualityData: false, hasReliabilityData: false };
  const ev = (prof.evidenceSummary ?? {}) as { hasQualityData?: boolean; hasReliabilityData?: boolean };
  return {
    hasQualityData: typeof ev.hasQualityData === "boolean" ? ev.hasQualityData : Number(prof.approvedSamplesCount || 0) >= MIN_APPROVED_SAMPLES,
    hasReliabilityData: typeof ev.hasReliabilityData === "boolean" ? ev.hasReliabilityData : Number(prof.deadlineReliabilityPct || 0) > 0,
  };
}

/**
 * Recompute evidence-backed Creative Intelligence Profiles from real approved work,
 * revision flags, and deadline reliability. Never invents scores: with no evidence the stored number is 0 and the
 * evidence summary says `hasQualityData` / `hasReliabilityData: false`, so readers show "insufficient data".
 * Accepts one user id, a list of ids, or nothing (every active user).
 */
export async function recomputeEmployeeIntelligenceProfiles(target?: string | string[]) {
  const targetIds = target === undefined ? null : Array.isArray(target) ? target : [target];
  if (targetIds && targetIds.length === 0) return [];

  const targetUsers = (
    await db
      .select()
      .from(usersTable)
      .where(targetIds ? and(eq(usersTable.isActive, true), inArray(usersTable.id, targetIds)) : eq(usersTable.isActive, true))
  ).filter((u) => String(u.systemRole || "").toUpperCase() !== "CLIENT");
  if (targetUsers.length === 0) return [];
  const ids = targetUsers.map((u) => u.id);

  const [tasks, posts] = await Promise.all([
    db.select().from(tasksTable).where(and(isNull(tasksTable.deletedAt), inArray(tasksTable.assigneeId, ids))),
    db
      .select()
      .from(contentPostsTable)
      .where(or(inArray(contentPostsTable.assigneeId, ids), inArray(contentPostsTable.editorId, ids), inArray(contentPostsTable.videographerId, ids))),
  ]);

  // The moment a task was really finished comes from its status events, not from `updatedAt` (which moves on any edit).
  const finishedIds = tasks.filter((t) => ["DONE", "COMPLETED"].includes(String(t.status || "")) && t.dueDate).map((t) => t.id);
  const completedAt = new Map<string, number>();
  if (finishedIds.length > 0) {
    const events = await db
      .select({ taskId: taskEventsTable.taskId, at: sql<Date>`max(${taskEventsTable.occurredAt})` })
      .from(taskEventsTable)
      .where(and(inArray(taskEventsTable.taskId, finishedIds), inArray(taskEventsTable.toStatus, ["DONE", "COMPLETED"])))
      .groupBy(taskEventsTable.taskId);
    for (const e of events) completedAt.set(e.taskId, new Date(e.at).getTime());
  }

  const profiles = [];

  for (const u of targetUsers) {
    const myTasks = tasks.filter((t) => t.assigneeId === u.id && t.status !== "CANCELLED");
    const completedTasks = myTasks.filter((t) => ["DONE", "COMPLETED"].includes(String(t.status || "")));
    const tasksWithDue = completedTasks.filter((t) => t.dueDate && completedAt.has(t.id));
    const onTimeTasks = tasksWithDue.filter((t) => istDate(new Date(completedAt.get(t.id)!)) <= istDate(t.dueDate!));
    const hasReliabilityData = tasksWithDue.length >= MIN_DEADLINE_SAMPLES;
    const deadlineReliabilityPct = hasReliabilityData ? Math.round((onTimeTasks.length / tasksWithDue.length) * 100) : 0;

    const myPosts = posts.filter(
      (p) => p.assigneeId === u.id || p.editorId === u.id || p.videographerId === u.id
    );
    const approvedPosts = myPosts.filter(
      (p) => p.approvalStatus === "APPROVED" || p.status === "ADMIN_APPROVED" || p.status === "PUBLISHED"
    );
    const revisedPosts = myPosts.filter(
      (p) => p.needsRevision === "true" || p.approvalStatus === "NEEDS_CHANGES"
    );
    const revisionRatePct =
      myPosts.length > 0 ? Math.round((revisedPosts.length / myPosts.length) * 100) : 0;

    // Evidence-backed quality score (from manager-approved work minus revision drag). No approved work: no score.
    const hasQualityData = approvedPosts.length >= MIN_APPROVED_SAMPLES;
    const qualityScore = hasQualityData
      ? Math.max(40, Math.round(Math.min(98, 72 + approvedPosts.length * 3) - revisionRatePct * 0.25))
      : 0;

    const specializations = new Set<string>();
    const roleUpper = String(u.role || u.systemRole || "").toUpperCase();
    const deptUpper = String(u.department || "").toUpperCase();
    if (roleUpper.includes("DESIGN") || deptUpper.includes("DESIGN")) specializations.add("DESIGN");
    if (roleUpper.includes("VIDEO") || roleUpper.includes("EDIT") || deptUpper.includes("VIDEO"))
      specializations.add("VIDEO_EDITING");
    if (roleUpper.includes("SOCIAL") || deptUpper.includes("SOCIAL")) specializations.add("SOCIAL_MEDIA");
    if (myPosts.some((p) => p.contentType === "REEL")) specializations.add("REELS");
    if (myPosts.some((p) => p.contentType === "POST" || p.contentType === "CAROUSEL"))
      specializations.add("STATIC_&_CAROUSEL");

    const clientIdsWorked = Array.from(new Set(myPosts.map((p) => p.clientId).filter(Boolean)));
    const evidenceSummary = {
      completedTasksCount: completedTasks.length,
      totalPostsHandled: myPosts.length,
      approvedPostsCount: approvedPosts.length,
      revisedPostsCount: revisedPosts.length,
      deadlineSamples: tasksWithDue.length,
      hasQualityData,
      hasReliabilityData,
      hasData: hasQualityData || hasReliabilityData,
      clientIdsWorked,
    };

    try {
      const [saved] = await db
        .insert(aiEmployeeProfilesTable)
        .values({
          id: crypto.randomUUID(),
          userId: u.id,
          specializations: Array.from(specializations),
          styleTags: [],
          preferredSoftware: [],
          avgTurnaroundHours: 0,
          revisionRatePct,
          qualityScore,
          deadlineReliabilityPct,
          approvedSamplesCount: approvedPosts.length,
          evidenceSummary,
          lastComputedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: aiEmployeeProfilesTable.userId,
          set: {
            specializations: Array.from(specializations),
            revisionRatePct,
            qualityScore,
            deadlineReliabilityPct,
            approvedSamplesCount: approvedPosts.length,
            evidenceSummary,
            lastComputedAt: new Date(),
          },
        })
        .returning();

      if (saved) profiles.push(saved);
    } catch (err) {
      // A user deleted while the job runs (the FK fails) is skipped; the rest of the run continues.
      logger.warn({ err, userId: u.id }, "employee intelligence profile upsert failed");
    }
  }

  return profiles;
}

/**
 * Rank employees for a deliverable using configurable weights:
 * Style/Specialization (30%), Workload/Capacity (25%), Quality (20%), Reliability (15%), Familiarity (10%).
 */
export async function rankEmployeesForDeliverable(params: {
  deliverableType: "REEL" | "PHOTO" | "CAROUSEL" | "DESIGN";
  clientId?: string | null;
  dueDate?: string | null;
}): Promise<CandidateMatch[]> {
  const settings = await getAiSettings();
  const checkDate = params.dueDate || todayIST();

  const [users, tasks, profileRows, approvedLeaves] = await Promise.all([
    db.select().from(usersTable).where(eq(usersTable.isActive, true)),
    // Only open work counts towards workload: never the whole task table.
    db
      .select()
      .from(tasksTable)
      .where(
        and(
          isNull(tasksTable.deletedAt),
          isNotNull(tasksTable.assigneeId),
          notInArray(sql`coalesce(${tasksTable.status}, 'TODO')`, ["DONE", "COMPLETED", "CANCELLED"]),
        ),
      ),
    db.select().from(aiEmployeeProfilesTable),
    db
      .select()
      .from(leaveRequestsTable)
      .where(
        and(
          eq(leaveRequestsTable.status, "APPROVED"),
          lte(leaveRequestsTable.startDate, checkDate),
          gte(leaveRequestsTable.endDate, checkDate)
        )
      ),
  ]);

  const profileMap = new Map(profileRows.map((p) => [p.userId, p]));
  // Users without a profile yet get theirs computed in one batch (not one query round per user).
  const missing = users
    .filter((u) => String(u.systemRole || "").toUpperCase() !== "CLIENT" && !profileMap.has(u.id))
    .map((u) => u.id);
  if (missing.length > 0) {
    for (const created of await recomputeEmployeeIntelligenceProfiles(missing)) profileMap.set(created.userId, created);
  }
  const onLeaveIds = new Set(approvedLeaves.map((l) => l.userId));

  const candidates: CandidateMatch[] = [];

  for (const u of users) {
    const sysRole = String(u.systemRole || "").toUpperCase();
    if (sysRole === "CLIENT") continue;

    const prof = profileMap.get(u.id);
    const { hasQualityData, hasReliabilityData } = profileEvidence(prof);

    const activeTasks = tasks.filter(
      (t) =>
        t.assigneeId === u.id &&
        !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || ""))
    );
    const estHours = activeTasks.reduce((s, t) => s + (Number(t.estimatedHours) || 2), 0);
    const capacity = Number(u.capacityHoursPerWeek) || 40;
    const utilizationPct = Math.round((estHours / capacity) * 100);
    const onLeave = onLeaveIds.has(u.id);

    // 1. Style / Specialization Match (0-100)
    const specs = (prof?.specializations || []).map((s) => s.toUpperCase());
    const roleStr = `${u.role || ""} ${u.department || ""}`.toUpperCase();
    let styleScore = 50;
    if (params.deliverableType === "REEL") {
      if (specs.includes("REELS") || specs.includes("VIDEO_EDITING") || roleStr.includes("VIDEO") || roleStr.includes("EDIT")) {
        styleScore = 95;
      } else if (roleStr.includes("DESIGN")) {
        styleScore = 70;
      }
    } else {
      if (specs.includes("DESIGN") || roleStr.includes("DESIGN") || roleStr.includes("PHOTO")) {
        styleScore = 95;
      } else if (roleStr.includes("SOCIAL")) {
        styleScore = 75;
      }
    }
    if (sysRole === "SUPER_ADMIN") styleScore = Math.min(styleScore, 30); // Co-founders/super-admins are fallback only

    // 2. Workload & Capacity Score (0-100)
    const workloadScore = onLeave ? 0 : Math.max(5, Math.min(100, 100 - utilizationPct));

    // 3. Historical Quality Score (0-100): only when there is approved work behind it.
    const qualityScore = hasQualityData ? Number(prof?.qualityScore) : null;

    // 4. Deadline Reliability Score (0-100): only when finished tasks with a due date exist.
    const reliabilityScore = hasReliabilityData ? Number(prof?.deadlineReliabilityPct) : null;

    // 5. Client Familiarity Score (0-100): only meaningful when a client is given.
    const clientIdsWorked: string[] = (prof?.evidenceSummary as any)?.clientIdsWorked || [];
    const familiarityScore = params.clientId ? (clientIdsWorked.includes(params.clientId) ? 100 : 0) : null;

    // A component with no evidence is left out and the remaining weights are renormalised: nobody is scored on
    // an invented default (review 5.2-27).
    const parts: Array<[number | null, number]> = [
      [styleScore, settings.weightStyle],
      [workloadScore, settings.weightWorkload],
      [qualityScore, settings.weightQuality],
      [reliabilityScore, settings.weightReliability],
      [familiarityScore, settings.weightFamiliarity],
    ];
    const usable = parts.filter((p): p is [number, number] => p[0] !== null && Number(p[1]) > 0);
    const totalWeight = usable.reduce((sum, [, w]) => sum + Number(w), 0) || 1;
    let weightedScore = usable.reduce((sum, [v, w]) => sum + v * Number(w), 0) / totalWeight;

    if (onLeave) weightedScore = Math.min(weightedScore, 10);

    const reasons: string[] = [];
    if (styleScore >= 90) reasons.push(`Strong ${params.deliverableType.toLowerCase()} specialization match`);
    if (!onLeave && utilizationPct < 70) reasons.push(`Available capacity (${utilizationPct}% load)`);
    if (onLeave) reasons.push("Currently on approved leave");
    if ((prof?.approvedSamplesCount || 0) > 0) reasons.push(`${prof?.approvedSamplesCount} approved deliverables`);
    if (familiarityScore === 100) reasons.push("Prior experience with this client");
    if (!hasQualityData && !hasReliabilityData) reasons.push("Insufficient history: ranked on fit and workload only");

    candidates.push({
      userId: u.id,
      name: u.name,
      role: u.systemRole || u.role || "EMPLOYEE",
      department: u.department || "General",
      score: Math.round(weightedScore),
      onLeave,
      activeAssignments: activeTasks.length,
      utilizationPct,
      qualityScore,
      deadlineReliabilityPct: reliabilityScore,
      hasData: hasQualityData || hasReliabilityData,
      reasons,
      evidence: {
        approvedSamplesCount: prof?.approvedSamplesCount || 0,
        revisionRatePct: Number(prof?.revisionRatePct || 0),
        completedTasksCount: Number((prof?.evidenceSummary as any)?.completedTasksCount || 0),
      },
    });
  }

  return candidates.sort((a, b) => b.score - a.score);
}
