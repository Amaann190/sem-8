import { Router } from "express";
import { db } from "@workspace/db";
import { shootsTable, clientsTable, projectsTable, usersTable, contentPostsTable } from "@workspace/db/schema";
import type { CrewAssignee } from "@workspace/db/schema";
import { eq, asc, and, isNull, inArray, ne, like } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { CreateShootBody, UpdateShootBody } from "@workspace/api-zod";
import { NotificationService } from "../services/notificationService";
import { escapeHtml, safeHttpUrl, sendSandboxedHtml } from "../lib/htmlSafety";
import { logger } from "../lib/logger";

const SHOOT_STATUSES = ["PLANNED", "CONFIRMED", "COMPLETED", "CANCELLED"];

/** Validates the Google Maps link at write time: only absolute http(s) URLs are stored. */
function validateMapsUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const url = safeHttpUrl(value);
  if (!url) throw createError("googleMapsUrl must be a valid http(s) URL", 400, undefined, "googleMapsUrl");
  return url;
}

function validateOptionalUuid(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !isValidUUID(value)) {
    throw createError(`Invalid ${field} format`, 400, undefined, field);
  }
  return value;
}


const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULT_START = "10:00";
const DEFAULT_END = "18:00";

type CrewEntry = CrewAssignee;

function validDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
}

function validTime(v: unknown, field: string): string {
  if (typeof v !== "string" || !TIME_RE.test(v)) throw createError(`${field} must be HH:mm`, 400, "INVALID_VALUE", field);
  return v;
}

/** A foreign-key violation from Postgres (the driver may wrap it in `cause`). */
function isFkViolation(err: any): boolean {
  return err?.code === "23503" || err?.cause?.code === "23503";
}

/**
 * Normalises the crew list: null/blank entries are dropped (old rows and clients send them), a bare id string is
 * accepted, every remaining entry needs a valid `userId` of an existing user. The user's name is filled in from the
 * database so call sheets and reports never show an id.
 */
async function cleanCrew(input: unknown): Promise<CrewEntry[]> {
  if (!Array.isArray(input)) throw createError("crewAssignees must be a list", 400, "INVALID_VALUE", "crewAssignees");
  if (input.length > 100) throw createError("Too many crew members (max 100)", 400, "INVALID_VALUE", "crewAssignees");
  const entries: CrewEntry[] = [];
  for (const raw of input) {
    if (raw === null || raw === undefined || raw === "") continue;
    const userId = typeof raw === "string" ? raw : (raw as any)?.userId;
    if (typeof userId !== "string" || !isValidUUID(userId)) {
      throw createError("Every crew member needs a valid userId", 400, "INVALID_VALUE", "crewAssignees");
    }
    const roleRaw = typeof raw === "object" ? (raw as any).role : undefined;
    const role = typeof roleRaw === "string" && roleRaw.trim() ? roleRaw.trim().slice(0, 60) : "Assistant";
    entries.push({ userId, role: role as CrewAssignee["role"] });
  }
  const unique = [...new Set(entries.map((e) => e.userId))];
  if (unique.length === 0) return [];
  const users = await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, unique));
  const nameById = new Map(users.map((u) => [u.id, u.name]));
  const missing = unique.filter((id) => !nameById.has(id));
  if (missing.length > 0) {
    throw createError("Some crew members do not exist", 400, "INVALID_VALUE", "crewAssignees", { unknownUserIds: missing });
  }
  return entries.map((e) => ({ ...e, userName: nameById.get(e.userId) }));
}

function cleanStringList(input: unknown, field: string, max: number): string[] {
  if (!Array.isArray(input)) throw createError(`${field} must be a list`, 400, "INVALID_VALUE", field);
  if (input.length > max) throw createError(`${field} has too many entries (max ${max})`, 400, "INVALID_VALUE", field);
  return input.filter((v) => v !== null && v !== undefined && v !== "").map((v) => String(v).slice(0, 200));
}

function cleanShotList(input: unknown): unknown[] {
  if (!Array.isArray(input)) throw createError("shotList must be a list", 400, "INVALID_VALUE", "shotList");
  if (input.length > 300) throw createError("shotList has too many entries (max 300)", 400, "INVALID_VALUE", "shotList");
  return input.filter((v) => v !== null && typeof v === "object");
}

async function assertClientAndProject(clientId: string | null, projectId: string | null) {
  if (clientId) {
    const [c] = await db.select({ id: clientsTable.id }).from(clientsTable).where(and(eq(clientsTable.id, clientId), isNull(clientsTable.deletedAt))).limit(1);
    if (!c) throw createError("Client not found", 404, "NOT_FOUND", "clientId");
  }
  if (projectId) {
    const [pr] = await db
      .select({ id: projectsTable.id, clientId: projectsTable.clientId })
      .from(projectsTable)
      .where(and(eq(projectsTable.id, projectId), isNull(projectsTable.deletedAt)))
      .limit(1);
    if (!pr) throw createError("Project not found", 404, "NOT_FOUND", "projectId");
    if (clientId && pr.clientId && pr.clientId !== clientId) {
      throw createError("The project belongs to another client", 400, "INVALID_VALUE", "projectId");
    }
  }
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * 409 when a crew member is already on another live shoot the same day with overlapping hours. The caller can pass
 * `allowCrewConflicts: true` to book anyway (a double booking is sometimes intended).
 */
async function assertNoCrewConflict(
  shootId: string | null,
  shootDate: string,
  startTime: string,
  endTime: string,
  crew: CrewEntry[],
) {
  if (crew.length === 0) return;
  const crewIds = new Set(crew.map((c) => c.userId));
  const conds = [eq(shootsTable.shootDate, shootDate), ne(shootsTable.status, "CANCELLED")];
  if (shootId) conds.push(ne(shootsTable.id, shootId));
  const sameDay = await db
    .select({ id: shootsTable.id, title: shootsTable.title, startTime: shootsTable.startTime, endTime: shootsTable.endTime, crew: shootsTable.crewAssignees })
    .from(shootsTable)
    .where(and(...conds));
  const conflicts: Array<{ shootId: string; title: string; userId: string }> = [];
  for (const other of sameDay) {
    const os = toMin(other.startTime && TIME_RE.test(other.startTime) ? other.startTime : DEFAULT_START);
    const oe = toMin(other.endTime && TIME_RE.test(other.endTime) ? other.endTime : DEFAULT_END);
    if (!(toMin(startTime) < oe && os < toMin(endTime))) continue;
    for (const c of Array.isArray(other.crew) ? other.crew : []) {
      const uid = typeof c === "string" ? c : (c as any)?.userId;
      if (typeof uid === "string" && crewIds.has(uid)) conflicts.push({ shootId: other.id, title: other.title, userId: uid });
    }
  }
  if (conflicts.length > 0) {
    throw createError("A crew member is already booked on another shoot at that time", 409, "CREW_CONFLICT", "crewAssignees", { conflicts });
  }
}

function notifyCrew(userIds: string[], title: string, message: string) {
  for (const userId of new Set(userIds)) {
    NotificationService.createNotification({
      userId,
      title,
      message,
      type: "CONTENT",
      priority: "HIGH",
      actionUrl: "/content",
    }).catch((err) => logger.warn({ err, userId }, "shoot crew notification failed"));
  }
}

const router = Router();

// GET /api/shoots — list scheduled production shoots
router.get("/", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const { clientId, status, month } = req.query as Record<string, string>;

  const conditions = [];
  if (clientId) conditions.push(eq(shootsTable.clientId, clientId));
  if (status) conditions.push(eq(shootsTable.status, status.toUpperCase()));
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    conditions.push(like(shootsTable.shootDate, `${month}%`));
  }

  const rows = await db
    .select({
      id: shootsTable.id,
      title: shootsTable.title,
      clientId: shootsTable.clientId,
      clientName: clientsTable.companyName,
      projectId: shootsTable.projectId,
      projectName: projectsTable.name,
      shootDate: shootsTable.shootDate,
      startTime: shootsTable.startTime,
      endTime: shootsTable.endTime,
      locationName: shootsTable.locationName,
      googleMapsUrl: shootsTable.googleMapsUrl,
      status: shootsTable.status,
      crewAssignees: shootsTable.crewAssignees,
      equipmentList: shootsTable.equipmentList,
      shotList: shootsTable.shotList,
      callSheetNotes: shootsTable.callSheetNotes,
      createdAt: shootsTable.createdAt,
    })
    .from(shootsTable)
    .leftJoin(clientsTable, eq(shootsTable.clientId, clientsTable.id))
    .leftJoin(projectsTable, eq(shootsTable.projectId, projectsTable.id))
    .where(and(isNull(clientsTable.deletedAt), ...conditions))
    .orderBy(asc(shootsTable.shootDate));

  return res.json(rows);
}));

// GET /api/shoots/:id — get shoot detail
router.get("/:id", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid shoot ID format", 400);

  const [shoot] = await db
    .select({
      id: shootsTable.id,
      title: shootsTable.title,
      clientId: shootsTable.clientId,
      clientName: clientsTable.companyName,
      projectId: shootsTable.projectId,
      projectName: projectsTable.name,
      shootDate: shootsTable.shootDate,
      startTime: shootsTable.startTime,
      endTime: shootsTable.endTime,
      locationName: shootsTable.locationName,
      googleMapsUrl: shootsTable.googleMapsUrl,
      status: shootsTable.status,
      crewAssignees: shootsTable.crewAssignees,
      equipmentList: shootsTable.equipmentList,
      shotList: shootsTable.shotList,
      callSheetNotes: shootsTable.callSheetNotes,
      createdAt: shootsTable.createdAt,
    })
    .from(shootsTable)
    .leftJoin(clientsTable, eq(shootsTable.clientId, clientsTable.id))
    .leftJoin(projectsTable, eq(shootsTable.projectId, projectsTable.id))
    .where(and(eq(shootsTable.id, id), isNull(clientsTable.deletedAt)));

  if (!shoot) throw createError("Shoot not found", 404);
  return res.json(shoot);
}));

// POST /api/shoots — schedule a new shoot
router.post("/", requirePermission("content.create"), validateBody(CreateShootBody), asyncHandler(async (req, res) => {
  const {
    title,
    clientId,
    projectId,
    shootDate,
    startTime,
    endTime,
    locationName,
    googleMapsUrl,
    status = "PLANNED",
    crewAssignees = [],
    equipmentList = [],
    shotList = [],
    callSheetNotes,
  } = req.body || {};

  if (!title || typeof title !== "string" || !title.trim()) {
    throw createError("Shoot title is required", 400, "INVALID_VALUE", "title");
  }
  if (title.length > 200) throw createError("title is too long (max 200)", 400, "INVALID_VALUE", "title");
  if (!shootDate) {
    throw createError("Shoot date (YYYY-MM-DD) is required", 400, "INVALID_VALUE", "shootDate");
  }
  if (!validDate(shootDate)) throw createError("shootDate must be a valid YYYY-MM-DD date", 400, "INVALID_VALUE", "shootDate");
  if (status !== undefined && !SHOOT_STATUSES.includes(status)) {
    throw createError(`status must be one of: ${SHOOT_STATUSES.join(", ")}`, 400, "INVALID_VALUE", "status");
  }
  const start = startTime ? validTime(startTime, "startTime") : DEFAULT_START;
  const end = endTime ? validTime(endTime, "endTime") : DEFAULT_END;
  if (toMin(end) <= toMin(start)) throw createError("endTime must be after startTime", 400, "INVALID_VALUE", "endTime");

  const safeMapsUrl = validateMapsUrl(googleMapsUrl);
  const cleanClientId = validateOptionalUuid(clientId, "clientId");
  const cleanProjectId = validateOptionalUuid(projectId, "projectId");
  await assertClientAndProject(cleanClientId, cleanProjectId);
  const crew = await cleanCrew(crewAssignees ?? []);
  const equipment = cleanStringList(equipmentList ?? [], "equipmentList", 200);
  const shots = cleanShotList(shotList ?? []);
  if (status !== "CANCELLED" && !req.body?.allowCrewConflicts) {
    await assertNoCrewConflict(null, shootDate, start, end, crew);
  }

  let shoot: typeof shootsTable.$inferSelect;
  try {
    [shoot] = await db
      .insert(shootsTable)
      .values({
        title: title.trim(),
        clientId: cleanClientId,
        projectId: cleanProjectId,
        shootDate,
        startTime: start,
        endTime: end,
        locationName: locationName || "Studio A",
        googleMapsUrl: safeMapsUrl,
        status,
        crewAssignees: crew,
        equipmentList: equipment,
        shotList: shots as any,
        callSheetNotes: callSheetNotes || null,
        createdBy: (req as any).userId,
      })
      .returning();
  } catch (err) {
    if (isFkViolation(err)) throw createError("A referenced client, project or user does not exist", 400, "FK_VIOLATION");
    throw err;
  }

  // Notify assigned crew members
  notifyCrew(
    crew.map((c) => c.userId),
    `🎬 Production Shoot Scheduled: ${shoot.title}`,
    `You are booked on ${shoot.shootDate} at ${shoot.locationName || "Studio"}.`,
  );

  return res.status(201).json(shoot);
}));

// PATCH /api/shoots/:id — update shoot & shot list
router.patch("/:id", requirePermission("content.edit"), validateBody(UpdateShootBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid shoot ID format", 400);

  const {
    title,
    clientId,
    projectId,
    shootDate,
    startTime,
    endTime,
    locationName,
    googleMapsUrl,
    status,
    crewAssignees,
    equipmentList,
    shotList,
    callSheetNotes,
  } = req.body || {};

  if (status !== undefined && !SHOOT_STATUSES.includes(status)) {
    throw createError(`status must be one of: ${SHOOT_STATUSES.join(", ")}`, 400, "INVALID_VALUE", "status");
  }
  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 200)) {
    throw createError("title must be 1 to 200 characters", 400, "INVALID_VALUE", "title");
  }
  if (shootDate !== undefined && !validDate(shootDate)) {
    throw createError("shootDate must be a valid YYYY-MM-DD date", 400, "INVALID_VALUE", "shootDate");
  }
  if (startTime !== undefined) validTime(startTime, "startTime");
  if (endTime !== undefined) validTime(endTime, "endTime");

  const cleanClientId = clientId !== undefined ? validateOptionalUuid(clientId, "clientId") : undefined;
  const cleanProjectId = projectId !== undefined ? validateOptionalUuid(projectId, "projectId") : undefined;
  const mapsUrl = googleMapsUrl !== undefined ? validateMapsUrl(googleMapsUrl) : undefined;
  const crew = crewAssignees !== undefined ? await cleanCrew(crewAssignees ?? []) : undefined;
  const equipment = equipmentList !== undefined ? cleanStringList(equipmentList, "equipmentList", 200) : undefined;
  const shots = shotList !== undefined ? cleanShotList(shotList ?? []) : undefined;

  const result = await db.transaction(async (tx) => {
    // Lock and re-read: the merged final state below (dates, times, crew) is validated against the current row.
    const [current] = await tx.select().from(shootsTable).where(eq(shootsTable.id, id)).limit(1).for("update");
    if (!current) throw createError("Shoot not found", 404);

    const finalClientId = cleanClientId !== undefined ? cleanClientId : current.clientId;
    const finalProjectId = cleanProjectId !== undefined ? cleanProjectId : current.projectId;
    if (cleanClientId !== undefined || cleanProjectId !== undefined) {
      await assertClientAndProject(finalClientId, finalProjectId);
    }

    const finalDate = shootDate ?? current.shootDate;
    const finalStart = startTime ?? current.startTime ?? DEFAULT_START;
    const finalEnd = endTime ?? current.endTime ?? DEFAULT_END;
    if (toMin(finalEnd) <= toMin(finalStart)) throw createError("endTime must be after startTime", 400, "INVALID_VALUE", "endTime");
    const finalStatus = status ?? current.status;
    const finalCrew: CrewEntry[] =
      crew ??
      (Array.isArray(current.crewAssignees)
        ? (current.crewAssignees as unknown[]).flatMap((c) =>
            c && typeof c === "object" && typeof (c as any).userId === "string" ? [c as CrewEntry] : [],
          )
        : []);

    const scheduleChanged = finalDate !== current.shootDate || finalStart !== (current.startTime ?? DEFAULT_START) || finalEnd !== (current.endTime ?? DEFAULT_END);
    const needsConflictCheck = (crew !== undefined || scheduleChanged || (status !== undefined && current.status === "CANCELLED"));
    if (needsConflictCheck && finalStatus !== "CANCELLED" && !req.body?.allowCrewConflicts) {
      await assertNoCrewConflict(id, finalDate, finalStart, finalEnd, finalCrew);
    }

    let row: typeof shootsTable.$inferSelect;
    try {
      [row] = await tx
        .update(shootsTable)
        .set({
          ...(title !== undefined && { title: title.trim() }),
          ...(cleanClientId !== undefined && { clientId: cleanClientId }),
          ...(cleanProjectId !== undefined && { projectId: cleanProjectId }),
          ...(shootDate !== undefined && { shootDate }),
          ...(startTime !== undefined && { startTime }),
          ...(endTime !== undefined && { endTime }),
          ...(locationName !== undefined && { locationName }),
          ...(mapsUrl !== undefined && { googleMapsUrl: mapsUrl }),
          ...(status !== undefined && { status }),
          ...(crew !== undefined && { crewAssignees: crew }),
          ...(equipment !== undefined && { equipmentList: equipment }),
          ...(shots !== undefined && { shotList: shots as any }),
          ...(callSheetNotes !== undefined && { callSheetNotes }),
          updatedAt: new Date(),
        })
        .where(eq(shootsTable.id, id))
        .returning();
    } catch (err) {
      if (isFkViolation(err)) throw createError("A referenced client, project or user does not exist", 400, "FK_VIOLATION");
      throw err;
    }
    return { row, before: current, scheduleChanged, finalCrew };
  });

  const { row: shoot, before, scheduleChanged, finalCrew } = result;

  // Tell the crew what changed (review 5.2-10): new members, removed members, a cancellation or a new schedule.
  const beforeIds = new Set(
    (Array.isArray(before.crewAssignees) ? (before.crewAssignees as unknown[]) : []).flatMap((c) =>
      c && typeof c === "object" && typeof (c as any).userId === "string" ? [(c as any).userId as string] : [],
    ),
  );
  const afterIds = new Set(finalCrew.map((c) => c.userId));
  const added = [...afterIds].filter((u) => !beforeIds.has(u));
  const removed = [...beforeIds].filter((u) => !afterIds.has(u));
  const cancelled = shoot.status === "CANCELLED" && before.status !== "CANCELLED";
  if (cancelled) {
    notifyCrew([...afterIds], `❌ Shoot Cancelled: ${shoot.title}`, `The shoot on ${shoot.shootDate} was cancelled.`);
  } else {
    notifyCrew(added, `🎬 Production Shoot Scheduled: ${shoot.title}`, `You are booked on ${shoot.shootDate} at ${shoot.locationName || "Studio"}.`);
    notifyCrew(removed, `Shoot Update: ${shoot.title}`, `You are no longer assigned to the shoot on ${shoot.shootDate}.`);
    const detailsChanged = scheduleChanged || (locationName !== undefined && locationName !== before.locationName);
    if (detailsChanged) {
      notifyCrew(
        [...afterIds].filter((u) => !added.includes(u)),
        `🎬 Shoot Updated: ${shoot.title}`,
        `Now ${shoot.shootDate}, ${shoot.startTime || DEFAULT_START}-${shoot.endTime || DEFAULT_END} at ${shoot.locationName || "Studio"}.`,
      );
    }
  }

  return res.json(shoot);
}));

// DELETE /api/shoots/:id — delete shoot
router.delete("/:id", requirePermission("content.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid shoot ID format", 400);

  const [deleted] = await db.delete(shootsTable).where(eq(shootsTable.id, id)).returning({ id: shootsTable.id });
  if (!deleted) throw createError("Shoot not found", 404);
  return res.status(204).send();
}));

// GET /api/shoots/:id/call-sheet-pdf — printable call sheet view
router.get("/:id/call-sheet-pdf", requirePermission("content.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid shoot ID format", 400);

  const [shoot] = await db
    .select({
      id: shootsTable.id,
      title: shootsTable.title,
      clientId: shootsTable.clientId,
      clientName: clientsTable.companyName,
      projectId: shootsTable.projectId,
      projectName: projectsTable.name,
      shootDate: shootsTable.shootDate,
      startTime: shootsTable.startTime,
      endTime: shootsTable.endTime,
      locationName: shootsTable.locationName,
      googleMapsUrl: shootsTable.googleMapsUrl,
      status: shootsTable.status,
      crewAssignees: shootsTable.crewAssignees,
      equipmentList: shootsTable.equipmentList,
      shotList: shootsTable.shotList,
      callSheetNotes: shootsTable.callSheetNotes,
      createdAt: shootsTable.createdAt,
    })
    .from(shootsTable)
    .leftJoin(clientsTable, eq(shootsTable.clientId, clientsTable.id))
    .leftJoin(projectsTable, eq(shootsTable.projectId, projectsTable.id))
    .where(and(eq(shootsTable.id, id), isNull(clientsTable.deletedAt)));

  if (!shoot) throw createError("Shoot not found", 404);

  const crew = Array.isArray(shoot.crewAssignees) ? (shoot.crewAssignees as any[]).filter((c) => c && typeof c === "object") : [];
  const equipment = Array.isArray(shoot.equipmentList) ? (shoot.equipmentList as string[]) : [];
  const shots = Array.isArray(shoot.shotList) ? (shoot.shotList as any[]) : [];

  const esc = escapeHtml;
  // Legacy rows may hold an unvalidated URL: only ever render an http(s) link.
  const mapsHref = safeHttpUrl(shoot.googleMapsUrl);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Production Call Sheet — ${esc(shoot.title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; margin: 0; padding: 32px; background: #fff; }
    .header { border-bottom: 3px solid #7c3aed; padding-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-start; }
    .badge { background: #f3e8ff; color: #6b21a8; font-weight: 700; padding: 4px 12px; border-radius: 9999px; font-size: 12px; text-transform: uppercase; }
    h1 { margin: 0 0 6px 0; font-size: 24px; color: #0f172a; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin: 24px 0; background: #f8fafc; padding: 16px; border-radius: 8px; border: 1px solid #e2e8f0; }
    .meta-item label { display: block; font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 600; margin-bottom: 4px; }
    .meta-item span { font-size: 14px; font-weight: 600; color: #1e293b; }
    .section-title { font-size: 14px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; margin: 24px 0 12px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; color: #64748b; background: #f1f5f9; padding: 8px 12px; border: 1px solid #e2e8f0; }
    td { font-size: 13px; padding: 8px 12px; border: 1px solid #e2e8f0; }
    .notes-box { background: #fffbeb; border: 1px solid #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 4px; font-size: 13px; margin-top: 16px; }
    @media print {
      body { padding: 0; }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size: 12px; font-weight: 700; color: #7c3aed; letter-spacing: 0.1em; text-transform: uppercase;">Agency OS • Production Studio</div>
      <h1>${esc(shoot.title)}</h1>
      <div style="font-size: 14px; color: #64748b;">Client: <strong>${esc(shoot.clientName || "Direct / Internal")}</strong> &bull; Project: ${esc(shoot.projectName || "Studio Shoot")}</div>
    </div>
    <div style="text-align: right;">
      <span class="badge">${esc(shoot.status)}</span>
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-item"><label>Shoot Date</label><span>📅 ${esc(shoot.shootDate)}</span></div>
    <div class="meta-item"><label>Call Time</label><span>⏰ ${esc(shoot.startTime)} – ${esc(shoot.endTime)}</span></div>
    <div class="meta-item"><label>Location</label><span>📍 ${esc(shoot.locationName || "Studio")}</span></div>
    <div class="meta-item"><label>Map Direction</label><span>${mapsHref ? `<a href="${esc(mapsHref)}" target="_blank" rel="noopener noreferrer" style="color: #7c3aed; text-decoration: underline;">Open Google Maps</a>` : "On Site"}</span></div>
  </div>

  <div class="section-title">👥 Crew & Production Cast</div>
  <table>
    <thead><tr><th>Role</th><th>Assignee</th><th>Contact / Status</th></tr></thead>
    <tbody>
      ${crew.length > 0 ? crew.map(c => `<tr><td><strong>${esc(c.role || "Crew")}</strong></td><td>${esc(c.userName || c.userId || "Assigned Crew")}</td><td>Confirmed</td></tr>`).join("") : '<tr><td colspan="3" style="text-align: center; color: #94a3b8;">No specific crew assignees attached</td></tr>'}
    </tbody>
  </table>

  <div class="section-title">🎬 Shot List & Scene Schedule</div>
  <table>
    <thead><tr><th style="width: 60px;">Scene #</th><th>Action / Description</th><th style="width: 100px;">Format</th><th style="width: 80px;">Est. Sec</th><th style="width: 80px;">Status</th></tr></thead>
    <tbody>
      ${shots.length > 0 ? shots.map(s => `<tr><td style="font-weight: 700;">#${esc(s.sceneNo || 1)}</td><td>${esc(s.description)}</td><td>${esc(s.format || "Reel / 9:16")}</td><td>${esc(s.durationSec || 15)}s</td><td>${s.isShot ? "✅ Shot" : "⏳ Planned"}</td></tr>`).join("") : '<tr><td colspan="5" style="text-align: center; color: #94a3b8;">No shots recorded yet</td></tr>'}
    </tbody>
  </table>

  <div class="section-title">🎥 Equipment & Gear Checklist</div>
  <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px;">
    ${equipment.length > 0 ? equipment.map(e => `<span style="background: #e2e8f0; font-size: 12px; font-weight: 500; padding: 4px 10px; border-radius: 4px;">☑ ${esc(e)}</span>`).join("") : '<span style="color: #94a3b8; font-size: 13px;">Standard studio equipment package</span>'}
  </div>

  ${shoot.callSheetNotes ? `
  <div class="section-title">📋 Director & Production Notes</div>
  <div class="notes-box">
    ${esc(shoot.callSheetNotes).replace(/\n/g, "<br/>")}
  </div>
  ` : ""}
</body>
</html>`;

  return sendSandboxedHtml(res, html);
}));

export default router;

