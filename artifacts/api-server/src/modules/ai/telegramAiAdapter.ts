import { db } from "@workspace/db";
import {
  aiActionBatchesTable,
  dailyOpsRecipientsTable,
  usersTable,
} from "@workspace/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { isManagerRole } from "../../middleware/auth";
import { logger } from "../../lib/logger";
import {
  approveAndExecuteBatch,
  processAiConversationMessage,
} from "./aiOrchestrator";
import { transcribeTelegramVoice } from "./voiceTranscriptionService";
import { readTelegramOffset, writeTelegramOffset } from "./telegramOffsetStore";

let telegramOffset = 0;
let offsetLoaded = false;
let pollingTimer: NodeJS.Timeout | null = null;
let isPolling = false;

async function tgCall(method: string, body: Record<string, any>) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json().catch((): null => null);
}

/**
 * Resolve an authorized management user for an incoming Telegram chat.
 * Only chats registered in daily_ops_recipients (active) are authorized.
 */
async function resolveAuthorizedTelegramManager(chatId: string): Promise<{
  userId: string;
  userRole: string;
  recipientName: string;
} | null> {
  const [recip] = await db
    .select()
    .from(dailyOpsRecipientsTable)
    .where(eq(dailyOpsRecipientsTable.telegramChatId, chatId))
    .limit(1);

  if (!recip || !recip.isActive) return null;

  // A chat must be linked to a real, active manager. A group chat with no linked user is never
  // allowed to act as anyone (previously it silently became the first SUPER_ADMIN).
  if (!recip.userId) return null;

  const [u] = await db
    .select({
      id: usersTable.id,
      systemRole: usersTable.systemRole,
      role: usersTable.role,
      isActive: usersTable.isActive,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
    })
    .from(usersTable)
    .where(and(eq(usersTable.id, recip.userId), isNull(usersTable.deletedAt)));
  if (!u || !u.isActive) return null;
  if (!(isManagerRole(u.systemRole) || isManagerRole(u.role) || u.isDelegatedAdmin)) return null;

  return {
    userId: u.id,
    userRole: u.systemRole || u.role || "MANAGER",
    recipientName: recip.name,
  };
}

export async function handleTelegramUpdate(update: any): Promise<{ handled: boolean; action?: string }> {
  // 1. Handle inline button callbacks (Approve All / Reject)
  if (update?.callback_query) {
    const cq = update.callback_query;
    const chatId = String(cq.message?.chat?.id || "");
    const data = String(cq.data || "");

    const auth = await resolveAuthorizedTelegramManager(chatId);
    if (!auth) {
      await tgCall("answerCallbackQuery", {
        callback_query_id: cq.id,
        text: "Unauthorized chat. Register this chat in Daily Ops settings.",
        show_alert: true,
      });
      return { handled: true, action: "unauthorized_callback" };
    }

    if (data.startsWith("ai_approve:")) {
      const batchId = data.slice("ai_approve:".length);
      try {
        const res = await approveAndExecuteBatch({
          batchId,
          approverUserId: auth.userId,
          approverRole: auth.userRole,
        });
        await tgCall("answerCallbackQuery", { callback_query_id: cq.id, text: "Batch Approved & Executed!" });
        await tgCall("sendMessage", {
          chat_id: chatId,
          text: `✅ Approved & Executed (${res.createdTaskIds.length} task(s) created).`,
        });
        return { handled: true, action: "approved_batch" };
      } catch (err: any) {
        await tgCall("answerCallbackQuery", {
          callback_query_id: cq.id,
          text: err?.message || "Approval failed",
          show_alert: true,
        });
        return { handled: true, action: "approve_failed" };
      }
    }

    if (data.startsWith("ai_reject:")) {
      const batchId = data.slice("ai_reject:".length);
      await db
        .update(aiActionBatchesTable)
        .set({ status: "REJECTED", rejectedReason: `Rejected via Telegram by ${auth.recipientName}`, updatedAt: new Date() })
        .where(and(eq(aiActionBatchesTable.id, batchId), eq(aiActionBatchesTable.status, "PENDING_APPROVAL")));
      await tgCall("answerCallbackQuery", { callback_query_id: cq.id, text: "Batch Rejected" });
      await tgCall("sendMessage", { chat_id: chatId, text: "❌ AI assignment batch rejected." });
      return { handled: true, action: "rejected_batch" };
    }
  }

  // 2. Handle text or voice messages / commands
  const msg = update?.message;
  if (!msg) return { handled: false };

  const chatId = String(msg.chat?.id || "");
  let rawText = String(msg.text || "").trim();

  if (!rawText && (msg.voice?.file_id || msg.audio?.file_id)) {
    const auth = await resolveAuthorizedTelegramManager(chatId);
    if (!auth) return { handled: false };
    const tr = await transcribeTelegramVoice(msg.voice?.file_id || msg.audio?.file_id);
    if (!tr.ok || !tr.transcript) {
      await tgCall("sendMessage", { chat_id: chatId, text: `🎙️ ${tr.error}` });
      return { handled: true, action: "voice_unconfigured" };
    }
    rawText = tr.transcript;
  }

  if (!rawText) return { handled: false };
  const cleanText = rawText.replace(/@AgencyBot/gi, "").trim();

  // Ignore bare /start command
  if (!cleanText || cleanText === "/start") return { handled: false };

  const auth = await resolveAuthorizedTelegramManager(chatId);
  if (!auth) {
    logger.warn({ chatId }, "[TelegramAI] Ignored message from unregistered chat");
    return { handled: false };
  }

  const aiResult = await processAiConversationMessage({
    channel: "TELEGRAM",
    externalChatId: chatId,
    userId: auth.userId,
    userRole: auth.userRole,
    message: cleanText,
  });

  const replyBody: Record<string, any> = {
    chat_id: chatId,
    text: aiResult.reply.slice(0, 3900),
    disable_web_page_preview: true,
  };

  if (aiResult.batch && aiResult.batch.status === "PENDING_APPROVAL") {
    replyBody.reply_markup = {
      inline_keyboard: [
        [
          { text: "✅ Approve All", callback_data: `ai_approve:${aiResult.batch.id}` },
          { text: "❌ Reject", callback_data: `ai_reject:${aiResult.batch.id}` },
        ],
      ],
    };
  }

  await tgCall("sendMessage", replyBody);
  return { handled: true, action: aiResult.intent };
}

export function startTelegramAiPolling() {
  if (process.env.NODE_ENV === "test" || !process.env.TELEGRAM_BOT_TOKEN || pollingTimer) return;

  pollingTimer = setInterval(async () => {
    if (isPolling) return;
    isPolling = true;
    try {
      if (!offsetLoaded) {
        // Resume where the previous process stopped (B-57). If the read fails, retry on the next tick.
        telegramOffset = Math.max(telegramOffset, await readTelegramOffset());
        offsetLoaded = true;
      }
      const res: any = await tgCall("getUpdates", {
        offset: telegramOffset,
        timeout: 0,
        limit: 20,
      });
      if (res?.ok && Array.isArray(res.result)) {
        for (const upd of res.result) {
          telegramOffset = Math.max(telegramOffset, Number(upd.update_id) + 1);
          await handleTelegramUpdate(upd).catch((err) =>
            logger.warn({ err, updateId: upd.update_id }, "[TelegramAI] Update error")
          );
          // Saved after each update so a crash replays at most the one in flight.
          await writeTelegramOffset(telegramOffset).catch((err) =>
            logger.warn({ err }, "[TelegramAI] Could not save the polling offset")
          );
        }
      }
    } catch (err) {
      logger.debug({ err }, "[TelegramAI] Poll error");
    } finally {
      isPolling = false;
    }
  }, 4000);

  pollingTimer.unref?.();
  logger.info("[TelegramAI] Two-way @AgencyBot command & approval listener started");
}

/**
 * Stops new polls. The shutdown does not wait for an update that is being handled: if the process exits first, its
 * offset is not saved and the next start handles that one update again.
 */
export function stopTelegramAiPolling() {
  if (pollingTimer) clearInterval(pollingTimer);
  pollingTimer = null;
}
