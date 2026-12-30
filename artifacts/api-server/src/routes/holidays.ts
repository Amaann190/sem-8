import { Router } from "express";
import { db } from "@workspace/db";
import { holidaysTable, leaveRequestsTable } from "@workspace/db/schema";
import { and, asc, count, eq, gte, lte } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate } from "../lib/validation";
import { hasPermission, requirePermission } from "../middleware/auth";
import { isValidDateString } from "../lib/payroll-calc";
import { validateBody } from "../middleware/validate";
import { CreateHolidayBody } from "@workspace/api-zod";

const router = Router();

/**
 * Approved leave requests whose dates include this day. Adding or deleting a holiday does not touch their balance or
 * days charged, so the answer of both carries this number and the card tells the person.
 */
async function countApprovedLeaveOn(executor: Pick<typeof db, "select">, date: string): Promise<number> {
  const [row] = await executor
    .select({ n: count() })
    .from(leaveRequestsTable)
    .where(and(eq(leaveRequestsTable.status, "APPROVED"), lte(leaveRequestsTable.startDate, date), gte(leaveRequestsTable.endDate, date)));
  return row.n;
}

// GET /api/holidays — list company & national holidays
router.get("/", requirePermission("attendance.view"), asyncHandler(async (_req, res) => {
  const rows = await db
    .select()
    .from(holidaysTable)
    .orderBy(asc(holidaysTable.date));
  return res.json(rows);
}));

// GET /api/holidays/access — may the caller add and delete holidays? (the Settings card asks this)
router.get("/access", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  return res.json({ canManage: hasPermission(req, "attendance.manage") });
}));

// POST /api/holidays — create new holiday
router.post("/", requirePermission("attendance.manage"), validateBody(CreateHolidayBody), asyncHandler(async (req, res) => {
  const { name, date, type = "COMPANY", isPaid = true } = req.body || {};

  if (!name || typeof name !== "string" || !name.trim()) {
    throw createError("Holiday name is required", 400);
  }
  if (name.trim().length > 120) {
    throw createError("Holiday name is too long (max 120 characters)", 400);
  }
  if (!isValidDateString(date)) {
    throw createError("Valid date in YYYY-MM-DD format is required (a real calendar date)", 400);
  }

  const [existing] = await db.select({ id: holidaysTable.id, name: holidaysTable.name }).from(holidaysTable).where(eq(holidaysTable.date, date)).limit(1);
  if (existing) {
    throw createError(`${date} is already a holiday (${existing.name})`, 409, "DUPLICATE_HOLIDAY", "date");
  }

  const approvedLeaveRequests = await countApprovedLeaveOn(db, date);

  // Payroll note: holidays are never deducted. A saved payroll month is a snapshot and does not change
  // when holidays are added or removed later.
  let row;
  try {
    [row] = await db
      .insert(holidaysTable)
      .values({
        name: name.trim(),
        date,
        type: ["NATIONAL", "FESTIVAL", "COMPANY"].includes(type) ? type : "COMPANY",
        isPaid: Boolean(isPaid),
      })
      .returning();
  } catch (err: any) {
    // Unique index on date: a concurrent request won the race.
    if (err?.code === "23505" || /holidays_date_unique_idx/.test(String(err?.message))) {
      throw createError(`${date} is already a holiday`, 409, "DUPLICATE_HOLIDAY", "date");
    }
    throw err;
  }

  return res.status(201).json({ ...row, approvedLeaveRequests });
}));

// DELETE /api/holidays/:id — delete holiday
router.delete("/:id", requirePermission("attendance.manage"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  const approvedLeaveRequests = await db.transaction(async (tx) => {
    const [deleted] = await tx.delete(holidaysTable).where(eq(holidaysTable.id, id)).returning({ date: holidaysTable.date });
    if (!deleted) throw createError("Holiday not found", 404);
    return countApprovedLeaveOn(tx, deleted.date);
  });
  return res.json({ approvedLeaveRequests });
}));

export default router;

