import { db } from "@workspace/db";
import { users } from "@workspace/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { AlertChannel } from "../lib/errorAlerts";
import { isDevOrTestEnv } from "../lib/jwt";
import { logger } from "../lib/logger";
import { defaultTransportSender, isValidTelegramChatId } from "./dailyOpsDeliveryService";
import { NotificationService } from "./notificationService";

export const IN_APP_TIMEOUT_MS = 3000;

/**
 * Where error alerts go. In-app to every active Super Admin, and to Telegram when TELEGRAM_BOT_TOKEN and
 * ERROR_ALERT_TELEGRAM_CHAT_ID are both set. No channels with ERROR_ALERTS=off, nor in development and tests unless
 * ERROR_ALERTS=on. A failed send is logged as a warning, never as an error, which would raise the next alert.
 */
export function buildAlertChannels(env: Record<string, string | undefined>): AlertChannel[] {
  const setting = env.ERROR_ALERTS?.trim().toLowerCase();
  if (setting === "off" || (isDevOrTestEnv(env) && setting !== "on")) return [];

  const channels: AlertChannel[] = [inAppChannel];
  const wanted = (env.ERROR_ALERT_TELEGRAM_CHAT_ID ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const chatIds = [...new Set(wanted.filter((id) => isValidTelegramChatId(id)))];
  if (wanted.some((id) => !isValidTelegramChatId(id))) {
    logger.warn("ERROR_ALERT_TELEGRAM_CHAT_ID has a value that is not a Telegram chat id. That value is ignored.");
  }
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (token && chatIds.length > 0) channels.push(telegramChannel(chatIds, token));
  return channels;
}

function telegramChannel(chatIds: string[], token: string): AlertChannel {
  return {
    name: "telegram",
    async send(alert) {
      await Promise.all(
        chatIds.map(async (destination) => {
          const result = await defaultTransportSender({ channel: "TELEGRAM", destination, text: alert.text, reportingDate: "" });
          // A fetch error can repeat the address, which holds the bot token.
          if (!result.ok) warnFailed("telegram", { reason: (result.error ?? "unknown").replaceAll(token, "[token]") });
        }),
      );
    },
  };
}

const inAppChannel: AlertChannel = {
  name: "in-app",
  wants: (alert) => !alert.databaseUnreachable,
  async send(alert) {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), IN_APP_TIMEOUT_MS);
    });
    try {
      await Promise.race([notifySuperAdmins(alert.title, alert.text), limit]);
    } catch (err) {
      warnFailed("in-app", { err });
    } finally {
      clearTimeout(timer);
    }
  },
};

async function notifySuperAdmins(title: string, message: string): Promise<void> {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.systemRole, "SUPER_ADMIN"), eq(users.isActive, true), isNull(users.deletedAt)));
  await NotificationService.createNotificationsForUsers(
    admins.map((admin) => admin.id),
    { title, message, type: "SYSTEM", priority: "URGENT" },
  );
}

function warnFailed(channel: string, detail: { reason: string } | { err: unknown }): void {
  logger.warn({ channel, ...detail }, "An error alert could not be sent");
}
