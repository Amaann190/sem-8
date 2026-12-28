import { db } from "@workspace/db";
import { dailyOpsSettingsTable, schedulerLocksTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import {
  generateAndSaveDailySnapshot,
  getZonedDateString,
  getZonedTimeString,
} from "./dailyOpsReportService";
import { deliverDailyOpsReport, TransportSender } from "./dailyOpsDeliveryService";
import { logger } from "../lib/logger";

const LOCK_NAME = "daily_ops_7pm_report";
const INSTANCE_ID = `api-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

export async function runScheduledDailyOpsTick(
  opts: { now?: Date; force?: boolean; sender?: TransportSender; retryDelaysMs?: number[] } = {}
): Promise<{ executed: boolean; reason: string; reportId?: string }> {
  const now = opts.now || new Date();

  const [settings] = await db
    .select()
    .from(dailyOpsSettingsTable)
    .where(eq(dailyOpsSettingsTable.id, "default"));

  if (settings && !settings.schedulerEnabled && !opts.force) {
    return { executed: false, reason: "Scheduler disabled" };
  }

  const timezone = settings?.timezone || "Asia/Kolkata";
  const cutoffTime = settings?.cutoffTime || "19:00";
  const todayStr = getZonedDateString(now, timezone);
  const currentHHMM = getZonedTimeString(now, timezone);

  if (!opts.force && currentHHMM < cutoffTime) {
    return { executed: false, reason: `Before cutoff (${currentHHMM} < ${cutoffTime} ${timezone})` };
  }

  const lockExpiry = new Date(now.getTime() + 5 * 60 * 1000);
  // Acquire distributed lock atomically and ensure today's run hasn't already completed
  const lockRows = await db.execute(sql`
    INSERT INTO scheduler_locks (lock_name, locked_by, locked_at, expires_at, last_run_key)
    VALUES (${LOCK_NAME}, ${INSTANCE_ID}, ${now}, ${lockExpiry}, NULL)
    ON CONFLICT (lock_name) DO UPDATE
      SET locked_by = ${INSTANCE_ID},
          locked_at = ${now},
          expires_at = ${lockExpiry}
      WHERE scheduler_locks.expires_at < ${now}
        AND (scheduler_locks.last_run_key IS DISTINCT FROM ${todayStr})
    RETURNING lock_name, last_run_key
  `);

  const acquired = Array.isArray((lockRows as any).rows)
    ? (lockRows as any).rows.length > 0
    : Array.isArray(lockRows) && lockRows.length > 0;

  if (!acquired) {
    return { executed: false, reason: "Already executed for today or lock held by another worker" };
  }

  try {
    const { report } = await generateAndSaveDailySnapshot({
      reportingDate: todayStr,
      cutoffTime,
      timezone,
      triggerType: "SCHEDULED",
      generatedBy: "SYSTEM_SCHEDULER",
    });

    await deliverDailyOpsReport(report.id, {
      sender: opts.sender,
      retryDelaysMs: opts.retryDelaysMs,
    });

    await db
      .update(schedulerLocksTable)
      .set({
        lastRunKey: todayStr,
        expiresAt: new Date(now.getTime() - 1000),
      })
      .where(eq(schedulerLocksTable.lockName, LOCK_NAME));

    return { executed: true, reason: "Snapshot generated and delivered", reportId: report.id };
  } catch (err: any) {
    logger.error({ err }, "[DailyOpsScheduler] Failed scheduled tick");
    await db
      .update(schedulerLocksTable)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schedulerLocksTable.lockName, LOCK_NAME))
      .catch(() => {});
    throw err;
  }
}

let schedulerInterval: NodeJS.Timeout | null = null;
let tickRunning = false;

export function startDailyOpsScheduler() {
  if (process.env.NODE_ENV === "test" || schedulerInterval) return;
  schedulerInterval = setInterval(() => {
    if (tickRunning) return; // a slow delivery must not be overtaken by the next tick
    tickRunning = true;
    runScheduledDailyOpsTick()
      .catch((err) => logger.error({ err }, "[DailyOpsScheduler] Tick error"))
      .finally(() => { tickRunning = false; });
  }, 30_000);
  schedulerInterval.unref?.();
  logger.info("[DailyOpsScheduler] Started background 30s tick (default 19:00 Asia/Kolkata)");
}

/** Stops the timer at shutdown. A tick that is already running is not waited for; its lock expires by itself. */
export function stopDailyOpsScheduler() {
  if (schedulerInterval) clearInterval(schedulerInterval);
  schedulerInterval = null;
}
