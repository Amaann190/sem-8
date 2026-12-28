import { db } from "@workspace/db";
import { schedulerLocksTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import { addDays, todayIST } from "../lib/ist";
import { logger } from "../lib/logger";
import { processAbsentForDate } from "../routes/attendance";

/**
 * Daily absent sweep. Once the IST day has ended (any time after midnight IST) the previous day is processed:
 * everybody without an attendance row becomes ABSENT, or ON_LEAVE with an approved leave (non-working days and
 * holidays are skipped by `processAbsentForDate` itself). It uses the same machinery as the daily-ops report job
 * (`dailyOpsScheduler.ts`): a `scheduler_locks` row claimed atomically, with `last_run_key` holding the date that
 * was done, so two API instances never both run it and a date is never processed twice. Because the target is
 * always "yesterday", a server that was down at midnight catches up on its next start.
 */
export const ABSENT_LOCK_NAME = "attendance_absent_sweep";
const INSTANCE_ID = `api-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
const TICK_MS = 5 * 60 * 1000;

export async function runAbsentSweepTick(
  opts: { now?: Date } = {},
): Promise<{ executed: boolean; reason: string; date: string; result?: unknown }> {
  const now = opts.now || new Date();
  const target = addDays(todayIST(now), -1);

  const lockExpiry = new Date(now.getTime() + 10 * 60 * 1000);
  const lockRows = await db.execute(sql`
    INSERT INTO scheduler_locks (lock_name, locked_by, locked_at, expires_at, last_run_key)
    VALUES (${ABSENT_LOCK_NAME}, ${INSTANCE_ID}, ${now}, ${lockExpiry}, NULL)
    ON CONFLICT (lock_name) DO UPDATE
      SET locked_by = ${INSTANCE_ID},
          locked_at = ${now},
          expires_at = ${lockExpiry}
      WHERE scheduler_locks.expires_at < ${now}
        AND scheduler_locks.last_run_key IS DISTINCT FROM ${target}
    RETURNING lock_name
  `);
  const acquired = Array.isArray((lockRows as any).rows)
    ? (lockRows as any).rows.length > 0
    : Array.isArray(lockRows) && lockRows.length > 0;
  if (!acquired) {
    return { executed: false, reason: "Already processed for that date or another instance holds the lock", date: target };
  }

  try {
    const result = await processAbsentForDate(target);
    await db
      .update(schedulerLocksTable)
      .set({ lastRunKey: target, expiresAt: new Date(now.getTime() - 1000) })
      .where(eq(schedulerLocksTable.lockName, ABSENT_LOCK_NAME));
    logger.info({ date: target, result }, "[AttendanceScheduler] Absent sweep done");
    return { executed: true, reason: "Processed", date: target, result };
  } catch (err) {
    // Release the lock without recording the date, so the next tick retries.
    await db
      .update(schedulerLocksTable)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schedulerLocksTable.lockName, ABSENT_LOCK_NAME))
      .catch(() => {});
    throw err;
  }
}

let timer: NodeJS.Timeout | null = null;

export function startAttendanceScheduler() {
  if (process.env.NODE_ENV === "test" || timer) return;
  const tick = () => {
    runAbsentSweepTick().catch((err) => logger.error({ err }, "[AttendanceScheduler] Tick error"));
  };
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  tick();
  logger.info("[AttendanceScheduler] Started: previous IST day is swept for absences once per day");
}

export function stopAttendanceScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
