import { db } from "@workspace/db";
import { agencySettingsTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";

/** B-57: the Telegram getUpdates offset lives on the settings row so a restart neither replays nor loses updates. */

/** The stored offset, or 0 when none has been saved yet. */
export async function readTelegramOffset(): Promise<number> {
  const [row] = await db
    .select({ offset: agencySettingsTable.telegramUpdateOffset })
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);
  const value = Number(row?.offset ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Saves the offset. It only ever moves forward, so a late or duplicate write cannot make the bot replay updates. */
export async function writeTelegramOffset(offset: number): Promise<void> {
  if (!Number.isFinite(offset) || offset <= 0) return;
  await db
    .insert(agencySettingsTable)
    .values({ id: "default", telegramUpdateOffset: offset })
    .onConflictDoUpdate({
      target: agencySettingsTable.id,
      set: {
        telegramUpdateOffset: sql`GREATEST(COALESCE(${agencySettingsTable.telegramUpdateOffset}, 0), ${offset})`,
      },
    });
}
