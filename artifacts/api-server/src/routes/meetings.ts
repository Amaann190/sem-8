import { Router } from "express";
import { safeHttpUrl } from "../lib/htmlSafety";
import { db } from "@workspace/db";
import { meetings, meetingAttendees, notifications, users, clients, projects } from "@workspace/db/schema";
import { eq, and, sql, inArray, or, ne, asc, gte, lt, type SQL } from "drizzle-orm";
import {
  requirePermission,
  canManageEnabledSection,
  canManageMeetingWorkspace,
} from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";
import { CreateMeetingBody, UpdateMeetingBody, UpdateMeetingStatusBody } from "@workspace/api-zod";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { meetingLogger } from "../lib/logger";
import { assertOneOf, assertTransition, type TransitionTable } from "../lib/stateMachine";
import { IST, startOfDayIST } from "../lib/ist";
import { countWhere, parseOptInPage, setTotalCount } from "../lib/pagination";
import { isValidDateString } from "../lib/payroll-calc";

// Two "shoot" models exist side by side and are deliberately NOT merged here (5.2-25):
//  1. the `shoots` table (routes/shoots.ts): a dedicated production record with crew/FKs, used by the shoots module;
//  2. "[SHOOT]" meetings (this file): a meeting whose title starts with "[SHOOT] " and whose description carries a
//     [[AGENCYOS_SHOOT_V1]] JSON block, used by the Meetings calendar.
// Both can book the same crew at the same time; findCrewConflicts below only sees meetings.
const MEETING_STATUSES = ["SCHEDULED", "COMPLETED", "CANCELLED"] as const;
type MeetingStatus = (typeof MEETING_STATUSES)[number];
/** Allowed status moves. A finished or cancelled meeting can only be put back to SCHEDULED (reopened). */
const MEETING_TRANSITIONS: TransitionTable<MeetingStatus> = {
  SCHEDULED: ["COMPLETED", "CANCELLED"],
  COMPLETED: ["SCHEDULED"],
  CANCELLED: ["SCHEDULED"],
};

/** Meeting times in notification text are India time, whatever timezone the server is in. */
function formatMeetingTime(at: Date): string {
  const text = at.toLocaleString("en-US", {
    timeZone: IST.zone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${text} IST`;
}

const DAY_MS = 24 * 60 * 60 * 1000; // an IST day is always 24 hours

const router = Router();
const SHOOT_TITLE_PREFIX = "[SHOOT] ";
const SHOOT_DETAILS_MARKER = "[[AGENCYOS_SHOOT_V1]]";

function normalizeShootDetails(input: any) {
  const limit = (value: unknown, maxLength: number) =>
    typeof value === "string" ? value.trim().slice(0, maxLength) : "";
  return {
    category: limit(input?.category, 80),
    objective: limit(input?.objective, 2000),
    shotList: limit(input?.shotList, 4000),
    deliverables: limit(input?.deliverables, 3000),
    equipment: limit(input?.equipment, 2000),
    referenceLink: limit(input?.referenceLink, 1000),
    notes: limit(input?.notes, 3000),
  };
}

function encodeMeetingDescription(description: unknown, shootDetails?: ReturnType<typeof normalizeShootDetails>) {
  const plainDescription = typeof description === "string"
    ? description.replace(/\n?\[\[AGENCYOS_SHOOT_V1\]\][\s\S]*$/, "").trim().slice(0, 5000)
    : "";
  if (!shootDetails) return plainDescription || null;
  const marker = `${SHOOT_DETAILS_MARKER}${encodeURIComponent(JSON.stringify(shootDetails))}`;
  return `${plainDescription}${plainDescription ? "\n\n" : ""}${marker}`;
}

async function findCrewConflicts(userIds: string[], start: Date, end: Date, excludeMeetingId?: string) {
  if (!userIds.length) return [];
  const conditions = [
    inArray(meetingAttendees.userId, userIds),
    eq(meetings.status, "SCHEDULED"),
    sql`${meetings.startTime} < ${end}`,
    sql`${meetings.endTime} > ${start}`,
  ];
  if (excludeMeetingId) conditions.push(ne(meetings.id, excludeMeetingId));
  return db.select({
    userId: meetingAttendees.userId,
    name: users.name,
    title: meetings.title,
  })
    .from(meetingAttendees)
    .innerJoin(meetings, eq(meetingAttendees.meetingId, meetings.id))
    .leftJoin(users, eq(meetingAttendees.userId, users.id))
    .where(and(...conditions));
}

function parseStoredShootDetails(description: string | null) {
  if (!description) return null;
  const markerIndex = description.lastIndexOf(SHOOT_DETAILS_MARKER);
  if (markerIndex < 0) return null;
  try {
    return normalizeShootDetails(JSON.parse(
      decodeURIComponent(description.slice(markerIndex + SHOOT_DETAILS_MARKER.length).trim()),
    ));
  } catch {
    return null;
  }
}

// The Meetings section is needed for everything except opening ONE meeting: invited people and shoot crew must be
// able to open the meeting their notification points at. `GET /:id` itself allows only the organizer and invitees.
router.use(tagGuard((req, res, next): void => {
  if (req.method === "GET" && isValidUUID(req.path.slice(1))) return next();
  if (!canManageMeetingWorkspace(
    (req as any).userSystemRole,
    (req as any).userConfiguredModules,
  )) {
    res.status(403).json({ error: "Forbidden: Enable the Meetings section to continue" });
    return;
  }
  next();
}, { kind: "check", name: "meetingsSection", except: ["GET /:id"] }));

// GET /meetings - List meetings with filters. Optional: `from` and `to` (YYYY-MM-DD, IST days, both included, by start
// time) and `limit`/`offset`/`page` (at most 200 rows, with X-Total-Count). Without them every meeting comes back.
router.get("/", requirePermission("meetings.view"), asyncHandler(async (req, res) => {
  const { clientId, projectId } = req.query as Record<string, string>;
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;
  const configuredModules = (req as any).userConfiguredModules;
  const canViewClients = canManageEnabledSection(userRole, "clients", configuredModules);
  const canViewProjects = canManageEnabledSection(userRole, "projects", configuredModules);
  const canViewTeam = canManageEnabledSection(userRole, "team", configuredModules);

  const conditions: any[] = [
    sql`(${meetings.clientId} IS NULL OR ${meetings.clientId} IN (SELECT id FROM clients WHERE deleted_at IS NULL))`,
  ];
  if (clientId) {
    if (!canViewClients) throw createError("Forbidden: Enable Clients to filter meetings by client", 403);
    if (!isValidUUID(clientId)) throw createError("Invalid clientId format", 400);
    conditions.push(eq(meetings.clientId, clientId));
  }
  if (projectId) {
    if (!canViewProjects) throw createError("Forbidden: Enable Projects to filter meetings by project", 403);
    if (!isValidUUID(projectId)) throw createError("Invalid projectId format", 400);
    conditions.push(eq(meetings.projectId, projectId));
  }
  const { from, to } = req.query;
  if (from) {
    if (!isValidDateString(from)) throw createError("from must be a date in YYYY-MM-DD format", 400, undefined, "from");
    conditions.push(gte(meetings.startTime, startOfDayIST(from)));
  }
  if (to) {
    if (!isValidDateString(to)) throw createError("to must be a date in YYYY-MM-DD format", 400, undefined, "to");
    conditions.push(lt(meetings.startTime, new Date(startOfDayIST(to).getTime() + DAY_MS)));
  }
  const page = parseOptInPage(req);
  const readMeetings = async (where?: SQL) => {
    const query = db.select().from(meetings).where(where).orderBy(asc(meetings.startTime), asc(meetings.id)).$dynamic();
    if (!page.requested) return query;
    setTotalCount(res, await countWhere(meetings, where));
    return query.limit(page.limit).offset(page.offset);
  };

  const isPrivileged = canManageMeetingWorkspace(userRole, (req as any).userConfiguredModules);

  let allMeetings;
  if (isPrivileged) {
    allMeetings = await readMeetings(conditions.length > 0 ? and(...conditions) : undefined);
  } else {
    // For regular employees, find meetings where they are organizer, creator, or attendee
    const attendeeMeetings = await db.select({ meetingId: meetingAttendees.meetingId })
      .from(meetingAttendees)
      .where(eq(meetingAttendees.userId, userId));
    const userMeetingIds = new Set(attendeeMeetings.map((a) => a.meetingId));

    const userOrConditions = [
      eq(meetings.organizerId, userId),
      eq(meetings.createdBy, userId),
    ];
    if (userMeetingIds.size > 0) {
      userOrConditions.push(inArray(meetings.id, Array.from(userMeetingIds)));
    }

    const userCondition = or(...userOrConditions)!;
    const finalConditions = conditions.length > 0 ? and(userCondition, ...conditions) : userCondition;

    allMeetings = await readMeetings(finalConditions);
  }

  if (allMeetings.length === 0) {
    return res.json([]);
  }

  const meetingIds = allMeetings.map((m) => m.id);
  const attendeesList = await db.select().from(meetingAttendees)
    .where(inArray(meetingAttendees.meetingId, meetingIds));
  const participantIds = Array.from(new Set([
    ...allMeetings.map((meeting) => meeting.organizerId).filter(Boolean),
    ...attendeesList.map((attendee) => attendee.userId).filter(Boolean),
  ])) as string[];
  const relatedClientIds = Array.from(new Set(allMeetings.map((meeting) => meeting.clientId).filter(Boolean))) as string[];
  const relatedProjectIds = Array.from(new Set(allMeetings.map((meeting) => meeting.projectId).filter(Boolean))) as string[];
  const [allUsers, allClients, allProjects] = await Promise.all([
    participantIds.length
      ? db.select({ id: users.id, name: users.name, email: users.email }).from(users)
          .where(inArray(users.id, participantIds))
      : Promise.resolve([]),
    canViewClients && relatedClientIds.length
      ? db.select({ id: clients.id, companyName: clients.companyName }).from(clients)
          .where(inArray(clients.id, relatedClientIds))
      : Promise.resolve([]),
    canViewProjects && relatedProjectIds.length
      ? db.select({ id: projects.id, name: projects.name }).from(projects)
          .where(inArray(projects.id, relatedProjectIds))
      : Promise.resolve([]),
  ]);

  const userMap = Object.fromEntries(allUsers.map((u) => [u.id, u]));
  const clientMap = Object.fromEntries(allClients.map((c) => [c.id, c.companyName]));
  const projectMap = Object.fromEntries(allProjects.map((p) => [p.id, p.name]));

  const attendeesByMeeting: Record<string, any[]> = {};
  attendeesList.forEach((a) => {
    if (!attendeesByMeeting[a.meetingId]) attendeesByMeeting[a.meetingId] = [];
    const uInfo = a.userId ? userMap[a.userId] : null;
    attendeesByMeeting[a.meetingId].push({
      ...a,
      name: a.name || uInfo?.name || "Guest",
      email: canViewTeam ? a.email || uInfo?.email || "" : "",
    });
  });

  const result = allMeetings.map((m) => ({
    ...m,
    clientId: canViewClients ? m.clientId : null,
    projectId: canViewProjects ? m.projectId : null,
    clientName: m.clientId ? clientMap[m.clientId] ?? null : null,
    projectName: m.projectId ? projectMap[m.projectId] ?? null : null,
    organizerName: m.organizerId ? userMap[m.organizerId]?.name ?? "Admin" : "Admin",
    startTime: m.startTime.toISOString(),
    endTime: m.endTime.toISOString(),
    attendees: attendeesByMeeting[m.id] ?? [],
  }));

  return res.json(result);
}));

// GET /meetings/:id - Get single meeting details
router.get("/:id", asyncHandler(async (req, res) => {
  const id = String(req.params.id ?? "");
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;
  const configuredModules = (req as any).userConfiguredModules;
  const canViewClients = canManageEnabledSection(userRole, "clients", configuredModules);
  const canViewProjects = canManageEnabledSection(userRole, "projects", configuredModules);
  const canViewTeam = canManageEnabledSection(userRole, "team", configuredModules);

  if (!isValidUUID(id)) throw createError("Invalid ID format", 400);

  const [m] = await db.select().from(meetings).where(eq(meetings.id, id));
  if (!m) throw createError("Meeting not found", 404);

  const attendeesList = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, id));
  const [currentUser] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  const isPrivileged = canManageMeetingWorkspace(userRole, (req as any).userConfiguredModules);
  const isAttendee = attendeesList.some((a) => a.userId === userId || (currentUser?.email && a.email === currentUser.email));
  const isOrganizer = m.organizerId === userId || m.createdBy === userId;

  if (!isPrivileged && !isAttendee && !isOrganizer) {
    throw createError("Forbidden: You do not have permission to view this meeting", 403);
  }

  const participantIds = Array.from(new Set([
    m.organizerId,
    ...attendeesList.map((attendee) => attendee.userId),
  ].filter(Boolean))) as string[];
  const [allUsers, allClients, allProjects] = await Promise.all([
    participantIds.length
      ? db.select({ id: users.id, name: users.name, email: users.email }).from(users)
          .where(inArray(users.id, participantIds))
      : Promise.resolve([]),
    canViewClients && m.clientId
      ? db.select({ id: clients.id, companyName: clients.companyName }).from(clients)
          .where(eq(clients.id, m.clientId))
      : Promise.resolve([]),
    canViewProjects && m.projectId
      ? db.select({ id: projects.id, name: projects.name }).from(projects)
          .where(eq(projects.id, m.projectId))
      : Promise.resolve([]),
  ]);

  const userMap = Object.fromEntries(allUsers.map((u) => [u.id, u]));
  const clientMap = Object.fromEntries(allClients.map((c) => [c.id, c.companyName]));
  const projectMap = Object.fromEntries(allProjects.map((p) => [p.id, p.name]));

  const attendees = attendeesList.map((a) => {
    const uInfo = a.userId ? userMap[a.userId] : null;
    return {
      ...a,
      name: a.name || uInfo?.name || "Guest",
      email: canViewTeam ? a.email || uInfo?.email || "" : "",
    };
  });

  return res.json({
    ...m,
    clientId: canViewClients ? m.clientId : null,
    projectId: canViewProjects ? m.projectId : null,
    clientName: m.clientId ? clientMap[m.clientId] ?? null : null,
    projectName: m.projectId ? projectMap[m.projectId] ?? null : null,
    organizerName: m.organizerId ? userMap[m.organizerId]?.name ?? "Admin" : "Admin",
    startTime: m.startTime.toISOString(),
    endTime: m.endTime.toISOString(),
    attendees,
  });
}));

// POST /meetings - Schedule a new meeting
router.post("/", requirePermission("meetings.create"), validateBody(CreateMeetingBody), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;
  const configuredModules = (req as any).userConfiguredModules;
  const canViewClients = canManageEnabledSection(userRole, "clients", configuredModules);
  const canViewProjects = canManageEnabledSection(userRole, "projects", configuredModules);
  const canViewTeam = canManageEnabledSection(userRole, "team", configuredModules);

  const {
    title,
    description,
    meetingLink,
    startTime,
    endTime,
    location,
    clientId,
    projectId,
    attendeeUserIds = [],
    meetingType = "MEETING",
    shootDetails,
  } = req.body;

  if (typeof title !== "string" || !title.trim() || title.trim().length > 200 || !startTime || !endTime) {
    throw createError("Title, start time, and end time are required", 400);
  }
  if (!["MEETING", "SHOOT"].includes(meetingType)) {
    throw createError("Invalid meeting type", 400);
  }
  if (meetingLink && !safeHttpUrl(meetingLink)) {
    throw createError("meetingLink must be a valid http(s) URL", 400);
  }
  const isShoot = meetingType === "SHOOT";
  if (isShoot && !canViewTeam) {
    throw createError("Forbidden: Enable Team to schedule and assign a shoot", 403);
  }
  const plainTitle = title.trim().replace(/^\[SHOOT\]\s*/, "");
  const cleanTitle = `${isShoot ? SHOOT_TITLE_PREFIX : ""}${plainTitle}`;
  if (isShoot && plainTitle.length > 194) throw createError("Shoot title must be 194 characters or fewer", 400);
  const cleanShootDetails = isShoot ? normalizeShootDetails(shootDetails) : undefined;
  if (isShoot && !cleanShootDetails?.category) {
    throw createError("Choose a shoot category", 400);
  }
  if (cleanShootDetails?.referenceLink) {
    try {
      const referenceUrl = new URL(cleanShootDetails.referenceLink);
      if (!["http:", "https:"].includes(referenceUrl.protocol)) throw new Error("Unsupported protocol");
    } catch {
      throw createError("Shoot reference link must use http or https", 400);
    }
  }

  const start = new Date(startTime);
  const end = new Date(endTime);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw createError("Invalid start or end time format", 400);
  }
  if (end.getTime() <= start.getTime()) {
    throw createError("End time must be after start time", 400);
  }

  if (clientId && !canViewClients) {
    throw createError("Forbidden: Enable Clients to link a client to this meeting", 403);
  }
  if (projectId && !canViewProjects) {
    throw createError("Forbidden: Enable Projects to link a project to this meeting", 403);
  }
  if (clientId && !isValidUUID(clientId)) throw createError("Invalid clientId format", 400);
  if (projectId && !isValidUUID(projectId)) throw createError("Invalid projectId format", 400);
  if (clientId) {
    const [client] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
    if (!client) throw createError("Client not found", 404);
  }
  if (projectId) {
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
    if (!project) throw createError("Project not found", 404);
  }

  if (!Array.isArray(attendeeUserIds)) {
    throw createError("attendeeUserIds must be an array", 400);
  }
  const finalAttendeeIds = Array.from(new Set(isShoot ? attendeeUserIds : [...attendeeUserIds, userId]));
  if (isShoot && finalAttendeeIds.length === 0) {
    throw createError("Assign at least one team member to this shoot", 400);
  }
  if (finalAttendeeIds.some((id) => typeof id !== "string" || !isValidUUID(id))) {
    throw createError("Invalid attendee ID", 400);
  }
  if (!canViewTeam && finalAttendeeIds.some((id) => id !== userId)) {
    throw createError("Forbidden: Enable Team to invite other users", 403);
  }
  const activeUsers = await db.select({
    id: users.id,
    name: users.name,
    email: users.email,
  }).from(users).where(and(
    eq(users.isActive, true),
    inArray(users.id, finalAttendeeIds),
  ));
  if (activeUsers.length !== finalAttendeeIds.length) {
    throw createError("One or more invitees are inactive or unavailable", 400);
  }
  if (isShoot) {
    const conflicts = await findCrewConflicts(finalAttendeeIds, start, end);
    if (conflicts.length) {
      const names = Array.from(new Set(conflicts.map((conflict) => conflict.name || "A team member")));
      throw createError(`Shoot crew already has a scheduled meeting during this time: ${names.join(", ")}`, 409);
    }
  }
  const [creator] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const creatorName = creator?.name || "A user";

  const durationMinutes = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000));

  const meetingId = crypto.randomUUID();
  const attendeesToInsert = finalAttendeeIds.map((uId) => {
    const u = activeUsers.find((user) => user.id === uId);
    return {
      id: crypto.randomUUID(),
      meetingId,
      userId: uId,
      name: u?.name ?? null,
      email: u?.email ?? null,
      status: !isShoot && uId === userId ? "ORGANIZER" : "INVITED",
    };
  });

  // The meeting and its attendees are written together: a failed attendee insert must not leave a meeting behind.
  const newMeeting = await db.transaction(async (tx) => {
    const [created] = await tx.insert(meetings).values({
      id: meetingId,
      title: cleanTitle,
      description: encodeMeetingDescription(description, cleanShootDetails),
      meetingLink: meetingLink ?? null,
      startTime: start,
      endTime: end,
      durationMinutes,
      location: location ?? null,
      organizerId: userId,
      clientId: clientId || null,
      projectId: projectId || null,
      createdBy: userId,
    }).returning();

    if (attendeesToInsert.length > 0) {
      await tx.insert(meetingAttendees).values(attendeesToInsert);
    }
    return created;
  });

  // Determine notify target user IDs (all invited except creator)
  const notifyUserIds = finalAttendeeIds.filter((id) => id !== userId);

  const formattedTime = formatMeetingTime(start);

  const notifPayload = isShoot
    ? {
        title: `🎬 New Shoot Scheduled: ${plainTitle}`,
        message: `${creatorName} assigned you to the ${cleanShootDetails?.category ? `${cleanShootDetails.category} ` : ""}Shoot "${plainTitle}" scheduled for ${formattedTime}.${location ? ` Location: ${location}.` : ""} Please check the call time and shoot specifications.`,
        type: "MEETING",
        priority: "HIGH" as const,
        action: "SHOOT_ASSIGNED",
        actionUrl: `/meetings?id=${meetingId}`,
        referenceId: meetingId,
        referenceType: "MEETING",
        createdBy: userId,
      }
    : {
        title: `📅 New Meeting: ${cleanTitle}`,
        message: `${creatorName} invited you to "${cleanTitle}" scheduled for ${formattedTime}.${meetingLink ? ` Link: ${meetingLink}` : ""}`,
        type: "MEETING",
        priority: "HIGH" as const,
        action: "MEETING_INVITED",
        actionUrl: `/meetings?id=${meetingId}`,
        referenceId: meetingId,
        referenceType: "MEETING",
        createdBy: userId,
      };

  // 1. Notify specific invited attendees
  if (notifyUserIds.length > 0) {
    await NotificationService.createNotificationsForUsers(notifyUserIds, notifPayload);
  }

  // Notify only root users and users explicitly granted the Meetings section.
  const candidates = isShoot ? [] : await db.select({
    id: users.id,
    systemRole: users.systemRole,
    role: users.role,
    allowedModules: users.allowedModules,
  }).from(users).where(sql`(${users.isActive} IS TRUE OR ${users.isActive} IS NULL)`);
  const adminIds = candidates
    .filter((candidate) => canManageMeetingWorkspace(
      candidate.systemRole ?? candidate.role,
      candidate.allowedModules,
    ))
    .map((candidate) => candidate.id);
  const unnotifiedAdmins = adminIds.filter((aId) => aId !== userId && !notifyUserIds.includes(aId));
  if (unnotifiedAdmins.length > 0) {
    await NotificationService.createNotificationsForUsers(unnotifiedAdmins, {
      ...notifPayload,
      title: `📅 New Meeting Created: ${cleanTitle}`,
      message: `${creatorName} created meeting "${cleanTitle}" scheduled for ${formattedTime}.`,
    });
  }

  meetingLogger.info(
    {
      meetingId,
      title: cleanTitle,
      organizerId: userId,
      attendeesCount: attendeesToInsert.length,
      startTime: start,
      endTime: end,
    },
    "Meeting created"
  );

  return res.status(201).json({
    ...newMeeting,
    startTime: newMeeting.startTime.toISOString(),
    endTime: newMeeting.endTime.toISOString(),
    attendees: attendeesToInsert,
  });
}));

// PUT /meetings/:id - Update an existing meeting
router.put("/:id", requirePermission("meetings.edit"), validateBody(UpdateMeetingBody), asyncHandler(async (req, res) => {
  const id = String(req.params.id ?? "");
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;
  const configuredModules = (req as any).userConfiguredModules;
  const canViewClients = canManageEnabledSection(userRole, "clients", configuredModules);
  const canViewProjects = canManageEnabledSection(userRole, "projects", configuredModules);
  const canViewTeam = canManageEnabledSection(userRole, "team", configuredModules);

  if (!isValidUUID(id)) throw createError("Invalid ID format", 400);

  const [existing] = await db.select().from(meetings).where(eq(meetings.id, id));
  if (!existing) throw createError("Meeting not found", 404);

  const isPrivileged = canManageMeetingWorkspace(userRole, (req as any).userConfiguredModules);
  if (!isPrivileged && existing.organizerId !== userId && existing.createdBy !== userId) {
    throw createError("Forbidden: You do not have permission to edit this meeting", 403);
  }

  const {
    title,
    description,
    meetingLink,
    startTime,
    endTime,
    location,
    status,
    clientId,
    projectId,
    attendeeUserIds,
    meetingType,
    shootDetails,
  } = req.body;

  if (typeof title !== "string" || !title.trim() || !startTime || !endTime) {
    throw createError("Title, start time, and end time are required", 400);
  }
  if (meetingType !== undefined && !["MEETING", "SHOOT"].includes(meetingType)) {
    throw createError("Invalid meeting type", 400);
  }
  const isShoot = meetingType === undefined
    ? existing.title.startsWith(SHOOT_TITLE_PREFIX)
    : meetingType === "SHOOT";
  const plainTitle = title.trim().replace(/^\[SHOOT\]\s*/, "");
  if (plainTitle.length > (isShoot ? 194 : 200)) {
    throw createError("Meeting title is too long", 400);
  }
  const cleanTitle = `${isShoot ? SHOOT_TITLE_PREFIX : ""}${plainTitle}`;
  const cleanShootDetails = isShoot
    ? (shootDetails === undefined ? parseStoredShootDetails(existing.description) : normalizeShootDetails(shootDetails)) ?? undefined
    : undefined;
  if (isShoot && !cleanShootDetails?.category) {
    throw createError("Choose a shoot category", 400);
  }
  if (cleanShootDetails?.referenceLink) {
    try {
      const referenceUrl = new URL(cleanShootDetails.referenceLink);
      if (!["http:", "https:"].includes(referenceUrl.protocol)) throw new Error("Unsupported protocol");
    } catch {
      throw createError("Shoot reference link must use http or https", 400);
    }
  }

  const start = new Date(startTime);
  const end = new Date(endTime);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw createError("Invalid start or end time format", 400);
  }

  if (end.getTime() <= start.getTime()) {
    throw createError("End time must be after start time", 400);
  }
  if (status != null) {
    assertOneOf(status, MEETING_STATUSES, "status");
    assertTransition(MEETING_TRANSITIONS, (existing.status ?? "SCHEDULED") as MeetingStatus, status, "meeting");
  }

  if (!canViewClients && clientId) {
    throw createError("Forbidden: Enable Clients to link a client to this meeting", 403);
  }
  if (!canViewProjects && projectId) {
    throw createError("Forbidden: Enable Projects to link a project to this meeting", 403);
  }
  const nextClientId = canViewClients && clientId !== undefined
    ? clientId || null
    : existing.clientId;
  const nextProjectId = canViewProjects && projectId !== undefined
    ? projectId || null
    : existing.projectId;
  if (nextClientId && !isValidUUID(nextClientId)) throw createError("Invalid clientId format", 400);
  if (nextProjectId && !isValidUUID(nextProjectId)) throw createError("Invalid projectId format", 400);
  if (nextClientId) {
    const [client] = await db.select({ id: clients.id }).from(clients)
      .where(eq(clients.id, nextClientId));
    if (!client) throw createError("Client not found", 404);
  }
  if (nextProjectId) {
    const [project] = await db.select({ id: projects.id }).from(projects)
      .where(eq(projects.id, nextProjectId));
    if (!project) throw createError("Project not found", 404);
  }

  let attendeesToInsert: Array<{
    id: string;
    meetingId: string;
    userId: string;
    name: string | null;
    email: string | null;
    status: string;
  }> | undefined;
  if (attendeeUserIds !== undefined) {
    if (!Array.isArray(attendeeUserIds)) {
      throw createError("attendeeUserIds must be an array", 400);
    }
    if (!canViewTeam) {
      throw createError("Forbidden: Enable Team to update meeting invitees", 403);
    }
    const current = await db.select({ userId: meetingAttendees.userId, status: meetingAttendees.status })
      .from(meetingAttendees)
      .where(eq(meetingAttendees.meetingId, id));
    const currentStatus = new Map(current.map((attendee) => [attendee.userId as string, attendee.status]));
    // The organizer stays on their own meeting; whoever is editing it is not added.
    const organizerId = existing.organizerId ?? userId;
    const finalIds = Array.from(new Set(isShoot ? attendeeUserIds : [...attendeeUserIds, organizerId]));
    if (isShoot && finalIds.length === 0) {
      throw createError("Assign at least one team member to this shoot", 400);
    }
    if (finalIds.some((inviteeId) => typeof inviteeId !== "string" || !isValidUUID(inviteeId))) {
      throw createError("Invalid attendee ID", 400);
    }
    const activeUsers = await db.select({
      id: users.id,
      name: users.name,
      email: users.email,
    }).from(users).where(and(
      // Someone deactivated after being invited must not make the meeting uneditable.
      or(eq(users.isActive, true), inArray(users.id, [...current.flatMap((a): string | string[] => a.userId ?? []), organizerId])),
      inArray(users.id, finalIds),
    ));
    if (activeUsers.length !== finalIds.length) {
      throw createError("One or more invitees are inactive or unavailable", 400);
    }
    attendeesToInsert = finalIds.map((inviteeId) => {
      const invitee = activeUsers.find((candidate) => candidate.id === inviteeId)!;
      return {
        id: crypto.randomUUID(),
        meetingId: id,
        userId: inviteeId,
        name: invitee.name,
        email: invitee.email,
        status: !isShoot && inviteeId === organizerId ? "ORGANIZER" : currentStatus.get(inviteeId) ?? "INVITED",
      };
    });
  }

  if (isShoot && (status ?? existing.status) === "SCHEDULED") {
    const assignedIds = attendeesToInsert
      ? attendeesToInsert.map((attendee) => attendee.userId)
      : (await db.select({ userId: meetingAttendees.userId })
          .from(meetingAttendees)
          .where(eq(meetingAttendees.meetingId, id)))
          .map((attendee) => attendee.userId)
          .filter(Boolean) as string[];
    if (!assignedIds.length) throw createError("Assign at least one team member to this shoot", 400);
    const conflicts = await findCrewConflicts(assignedIds, start, end, id);
    if (conflicts.length) {
      const names = Array.from(new Set(conflicts.map((conflict) => conflict.name || "A team member")));
      throw createError(`Shoot crew already has a scheduled meeting during this time: ${names.join(", ")}`, 409);
    }
  }

  if (meetingLink && !safeHttpUrl(meetingLink)) {
    throw createError("meetingLink must be a valid http(s) URL", 400);
  }

  const durationMinutes = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60000));

  // Meeting row and attendee set change together or not at all.
  const updatedMeeting = await db.transaction(async (tx) => {
    const [row] = await tx.update(meetings)
      .set({
        title: cleanTitle,
        description: encodeMeetingDescription(description, cleanShootDetails),
        meetingLink: meetingLink ?? null,
        startTime: start,
        endTime: end,
        durationMinutes,
        location: location ?? null,
        status: status || existing.status,
        clientId: nextClientId,
        projectId: nextProjectId,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(meetings.id, id))
      .returning();

    if (attendeesToInsert) {
      await tx.delete(meetingAttendees).where(eq(meetingAttendees.meetingId, id));
      if (attendeesToInsert.length > 0) await tx.insert(meetingAttendees).values(attendeesToInsert);
    }
    return row;
  });

  const [updater] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const updaterName = updater?.name || "A user";

  // If attendeeUserIds was provided in payload, sync attendees
  if (attendeesToInsert) {
    const notifyUserIds = attendeesToInsert
      .map((attendee) => attendee.userId)
      .filter((attendeeId) => attendeeId !== userId);
    const formattedTime = formatMeetingTime(start);

    if (notifyUserIds.length > 0) {
      await NotificationService.createNotificationsForUsers(notifyUserIds, {
        title: `📝 Updated Meeting: ${title}`,
        message: `${updaterName} updated meeting details for "${title}" scheduled for ${formattedTime}.${meetingLink ? ` Link: ${meetingLink}` : ""}`,
        type: "MEETING",
        priority: "MEDIUM",
        action: "MEETING_UPDATED",
        actionUrl: `/meetings?id=${id}`,
        referenceId: id,
        referenceType: "MEETING",
        createdBy: userId,
      });
    }
  }

  meetingLogger.info({ meetingId: id, title, updatedBy: userId }, "Meeting updated");

  return res.json({
    ...updatedMeeting,
    startTime: updatedMeeting.startTime.toISOString(),
    endTime: updatedMeeting.endTime.toISOString(),
  });
}));

// PATCH /meetings/:id/status - Quick status change (e.g. COMPLETED, CANCELLED)
router.patch("/:id/status", requirePermission("meetings.edit"), validateBody(UpdateMeetingStatusBody), asyncHandler(async (req, res) => {
  const id = String(req.params.id ?? "");
  const { status } = req.body;
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;

  if (!isValidUUID(id)) throw createError("Invalid ID format", 400);
  if (!status) throw createError("Status is required", 400);
  assertOneOf(status, MEETING_STATUSES, "status");

  const [existing] = await db.select().from(meetings).where(eq(meetings.id, id));
  if (!existing) throw createError("Meeting not found", 404);

  const isPrivileged = canManageMeetingWorkspace(userRole, (req as any).userConfiguredModules);
  if (!isPrivileged && existing.organizerId !== userId && existing.createdBy !== userId) {
    throw createError("Forbidden: You do not have permission to modify this meeting", 403);
  }
  assertTransition(MEETING_TRANSITIONS, (existing.status ?? "SCHEDULED") as MeetingStatus, status, "meeting");

  // Putting a shoot back on the calendar must not double-book its crew.
  if (status === "SCHEDULED" && existing.status !== "SCHEDULED" && existing.title.startsWith(SHOOT_TITLE_PREFIX)) {
    const crew = (await db.select({ userId: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, id)))
      .map((a) => a.userId)
      .filter(Boolean) as string[];
    const conflicts = await findCrewConflicts(crew, existing.startTime, existing.endTime, id);
    if (conflicts.length) {
      const names = Array.from(new Set(conflicts.map((conflict) => conflict.name || "A team member")));
      throw createError(`Shoot crew already has a scheduled meeting during this time: ${names.join(", ")}`, 409);
    }
  }

  const [updated] = await db.update(meetings)
    .set({
      status,
      updatedBy: userId,
      updatedAt: new Date(),
    })
    .where(and(eq(meetings.id, id), sql`COALESCE(${meetings.status}, 'SCHEDULED') = ${existing.status ?? "SCHEDULED"}`))
    .returning();
  if (!updated) throw createError("Meeting status changed meanwhile; reload and try again", 409, "STATUS_CONFLICT", "status");

  const [updater] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const updaterName = updater?.name || "A user";

  // Notify all attendees
  const attendeesList = await db.select({ userId: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, id));
  const notifyUserIds = Array.from(new Set(attendeesList.map((a) => a.userId).filter(Boolean))).filter((uId) => uId !== userId) as string[];

  let statusTitle = "🔄 Meeting Status Updated";
  if (status === "CANCELLED") statusTitle = "❌ Meeting Cancelled";
  if (status === "COMPLETED") statusTitle = "✅ Meeting Completed";

  if (notifyUserIds.length > 0) {
    await NotificationService.createNotificationsForUsers(notifyUserIds, {
      title: statusTitle,
      message: `${updaterName} updated status of meeting "${existing.title}" to ${status}.`,
      type: "MEETING",
      priority: "HIGH",
      action: "MEETING_STATUS_CHANGED",
      actionUrl: `/meetings?id=${id}`,
      referenceId: id,
      referenceType: "MEETING",
      createdBy: userId,
    });
  }

  meetingLogger.info({ meetingId: id, status, updatedBy: userId }, "Meeting status updated");

  return res.json({
    ...updated,
    startTime: updated.startTime.toISOString(),
    endTime: updated.endTime.toISOString(),
  });
}));

// DELETE /meetings/:id - Delete / cancel meeting
router.delete("/:id", requirePermission("meetings.delete"), asyncHandler(async (req, res) => {
  const id = String(req.params.id ?? "");
  const userId = (req as any).userId;
  const userRole = (req as any).userSystemRole;

  if (!isValidUUID(id)) throw createError("Invalid ID format", 400);

  const [existing] = await db.select().from(meetings).where(eq(meetings.id, id));
  if (!existing) throw createError("Meeting not found", 404);

  const isPrivileged = canManageMeetingWorkspace(userRole, (req as any).userConfiguredModules);
  if (!isPrivileged && existing.organizerId !== userId && existing.createdBy !== userId) {
    throw createError("Forbidden: You do not have permission to delete this meeting", 403);
  }

  const [deleter] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const deleterName = deleter?.name || "A user";

  const attendeesList = await db.select({ userId: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, id));
  const notifyUserIds = Array.from(new Set(attendeesList.map((a) => a.userId).filter(Boolean))).filter((uId) => uId !== userId) as string[];

  await db.delete(meetings).where(eq(meetings.id, id));

  if (notifyUserIds.length > 0) {
    await NotificationService.createNotificationsForUsers(notifyUserIds, {
      title: "🗑️ Meeting Deleted",
      message: `${deleterName} deleted the meeting "${existing.title}".`,
      type: "MEETING",
      priority: "HIGH",
      action: "MEETING_DELETED",
      actionUrl: "/meetings",
      referenceId: id,
      referenceType: "MEETING",
      createdBy: userId,
    });
  }

  meetingLogger.info({ meetingId: id, title: existing.title, deletedBy: userId }, "Meeting cancelled/deleted");

  return res.json({ success: true, message: "Meeting cancelled" });
}));

export default router;
