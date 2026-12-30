import { db } from "@workspace/db";
import {
  dailyOpsDeliveryLogsTable,
  dailyOpsRecipientsTable,
  dailyOpsReportsTable,
  dailyOpsSettingsTable,
} from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { NotificationService } from "./notificationService";
import { logger } from "../lib/logger";

export function isValidE164Phone(phone?: string | null): boolean {
  if (!phone) return false;
  return /^\+[1-9]\d{6,14}$/.test(phone.trim());
}

export function isValidTelegramChatId(chatId?: string | null): boolean {
  if (!chatId) return false;
  return /^-?\d{5,20}$/.test(chatId.trim());
}

export function maskDestination(value: string): string {
  const s = value.trim();
  if (s.length <= 4) return "****";
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

export function chunkText(text: string, maxLen = 3800): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf("\n", maxLen);
    if (cut <= 0) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export interface DeliveryTransportResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
  retryable?: boolean;
  tokenExpired?: boolean;
}

export type TransportSender = (params: {
  channel: "TELEGRAM" | "WHATSAPP";
  destination: string;
  text: string;
  templateName?: string | null;
  templateLang?: string | null;
  reportingDate: string;
}) => Promise<DeliveryTransportResult>;

export const defaultTransportSender: TransportSender = async ({
  channel,
  destination,
  text,
  templateName,
  templateLang,
  reportingDate,
}) => {
  if (channel === "TELEGRAM") {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) {
      return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured on server", retryable: false };
    }
    const chunks = chunkText(text, 3900);
    let lastMsgId = "";
    for (const part of chunks) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          signal: AbortSignal.timeout(10_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: destination,
            text: part,
            disable_web_page_preview: true,
          }),
        });
        const json: any = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) {
          const isAuth = res.status === 401 || res.status === 403;
          return {
            ok: false,
            error: json.description || `Telegram HTTP ${res.status}`,
            retryable: res.status === 429 || res.status >= 500,
            tokenExpired: res.status === 401,
          };
        }
        lastMsgId = String(json.result?.message_id || "");
      } catch (err: any) {
        return { ok: false, error: err?.message || "Telegram network error", retryable: true };
      }
    }
    return { ok: true, providerMessageId: lastMsgId };
  }

  // Official Meta WhatsApp Business Platform Cloud API
  const waToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = process.env.WHATSAPP_API_VERSION || "v21.0";
  if (!waToken || !phoneNumberId) {
    return {
      ok: false,
      error: "WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID not configured on server",
      retryable: false,
    };
  }

  const normalizedTo = destination.replace(/^\+/, "");
  const useTemplate = Boolean(templateName && process.env.WHATSAPP_USE_TEMPLATE === "true");
  const payload = useTemplate
    ? {
        messaging_product: "whatsapp",
        to: normalizedTo,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLang || "en" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: reportingDate },
                { type: "text", text: text.slice(0, 900) },
              ],
            },
          ],
        },
      }
    : {
        messaging_product: "whatsapp",
        to: normalizedTo,
        type: "text",
        text: { body: text.slice(0, 4096) },
      };

  try {
    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${waToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = json?.error?.code;
      const tokenExpired = res.status === 401 || code === 190;
      return {
        ok: false,
        error: json?.error?.message || `WhatsApp Cloud API HTTP ${res.status}`,
        retryable: !tokenExpired && (res.status === 429 || res.status >= 500),
        tokenExpired,
      };
    }
    return { ok: true, providerMessageId: json?.messages?.[0]?.id || "wa-sent" };
  } catch (err: any) {
    return { ok: false, error: err?.message || "WhatsApp network error", retryable: true };
  }
};

async function sendWithBackoff(
  sender: TransportSender,
  args: Parameters<TransportSender>[0],
  retryDelaysMs: number[]
): Promise<{ result: DeliveryTransportResult; attempts: number }> {
  let attempts = 0;
  let lastResult: DeliveryTransportResult = { ok: false, error: "Unknown" };

  for (let i = 0; i <= retryDelaysMs.length; i++) {
    attempts++;
    lastResult = await sender(args);
    if (lastResult.ok || !lastResult.retryable || lastResult.tokenExpired) {
      return { result: lastResult, attempts };
    }
    if (i < retryDelaysMs.length && retryDelaysMs[i] > 0) {
      await new Promise((r) => setTimeout(r, retryDelaysMs[i]));
    }
  }
  return { result: lastResult, attempts };
}

type DeliveryOptions = { sender?: TransportSender; retryDelaysMs?: number[]; forceRetryLogIds?: string[] };

// One delivery per report at a time (single API instance): a double click, or a click while the scheduler is still
// sending, waits for the running delivery instead of sending the PENDING messages a second time.
const inFlight = new Map<string, ReturnType<typeof runDelivery>>();

export function deliverDailyOpsReport(reportId: string, options: DeliveryOptions = {}) {
  let running = inFlight.get(reportId);
  if (!running) {
    running = runDelivery(reportId, options).finally(() => inFlight.delete(reportId));
    inFlight.set(reportId, running);
  }
  return running;
}

async function runDelivery(reportId: string, options: DeliveryOptions) {
  const sender = options.sender || defaultTransportSender;
  const retryDelaysMs = options.retryDelaysMs ?? [1000, 3000];

  const [report] = await db
    .select()
    .from(dailyOpsReportsTable)
    .where(eq(dailyOpsReportsTable.id, reportId));
  if (!report) throw new Error(`DailyOpsReport ${reportId} not found`);

  const [settings] = await db
    .select()
    .from(dailyOpsSettingsTable)
    .where(eq(dailyOpsSettingsTable.id, "default"));

  const recipients = await db
    .select()
    .from(dailyOpsRecipientsTable)
    .where(eq(dailyOpsRecipientsTable.isActive, true));

  if (recipients.length === 0) {
    await db
      .update(dailyOpsReportsTable)
      .set({ deliveryStatus: "SKIPPED" })
      .where(eq(dailyOpsReportsTable.id, reportId));
    return { sent: 0, failed: 0, skipped: 1 };
  }

  // Group employee reports into concise sections to avoid excessive messages
  const empSectionText =
    Array.isArray(report.employeeReports) && report.employeeReports.length > 0
      ? [
          `📋 Agency OS EMPLOYEE-WISE BREAKDOWN (${report.reportingDate})`,
          "",
          ...report.employeeReports.map((er: any) => er.reportText || ""),
        ].join("\n\n")
      : "";

  let sentCount = 0;
  let failedCount = 0;
  let tokenExpiredNotified = false;

  for (const r of recipients) {
    const channels: Array<{ ch: "TELEGRAM" | "WHATSAPP"; dest: string }> = [];
    if ((r.channel === "TELEGRAM" || r.channel === "BOTH") && settings?.telegramEnabled !== false) {
      if (isValidTelegramChatId(r.telegramChatId)) {
        channels.push({ ch: "TELEGRAM", dest: r.telegramChatId!.trim() });
      }
    }
    if ((r.channel === "WHATSAPP" || r.channel === "BOTH") && settings?.whatsappEnabled) {
      if (isValidE164Phone(r.whatsappPhone)) {
        channels.push({ ch: "WHATSAPP", dest: r.whatsappPhone!.trim() });
      }
    }

    for (const { ch, dest } of channels) {
      const payloads: Array<{ type: "CONSOLIDATED" | "EMPLOYEE_GROUPED"; text: string }> = [];
      if (r.receiveConsolidated) {
        payloads.push({ type: "CONSOLIDATED", text: report.consolidatedText });
      }
      if (r.receiveEmployeeReports && empSectionText && ch !== "TELEGRAM") {
        payloads.push({ type: "EMPLOYEE_GROUPED", text: empSectionText });
      }

      for (const item of payloads) {
        const dedupeKey = `${reportId}:${r.id}:${ch}:${item.type}`;
        const [existingLog] = await db
          .select()
          .from(dailyOpsDeliveryLogsTable)
          .where(eq(dailyOpsDeliveryLogsTable.dedupeKey, dedupeKey));

        // Duplicate-send prevention: never resend an already SENT message
        if (existingLog && existingLog.status === "SENT") {
          sentCount++;
          continue;
        }

        const logId = existingLog?.id || crypto.randomUUID();
        if (!existingLog) {
          await db.insert(dailyOpsDeliveryLogsTable).values({
            id: logId,
            reportId,
            recipientId: r.id,
            recipientName: r.name,
            channel: ch,
            destination: maskDestination(dest),
            messageType: item.type,
            dedupeKey,
            status: "PENDING",
            attemptCount: 0,
            maxAttempts: retryDelaysMs.length + 1,
          });
        }

        const { result, attempts } = await sendWithBackoff(
          sender,
          {
            channel: ch,
            destination: dest,
            text: item.text,
            templateName: settings?.whatsappTemplateName,
            templateLang: settings?.whatsappTemplateLang,
            reportingDate: report.reportingDate,
          },
          retryDelaysMs
        );

        const prevAttempts = existingLog?.attemptCount || 0;
        if (result.ok) {
          sentCount++;
          await db
            .update(dailyOpsDeliveryLogsTable)
            .set({
              status: "SENT",
              attemptCount: prevAttempts + attempts,
              providerMessageId: result.providerMessageId || null,
              errorMessage: null,
              sentAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(dailyOpsDeliveryLogsTable.id, logId));
        } else {
          failedCount++;
          await db
            .update(dailyOpsDeliveryLogsTable)
            .set({
              status: "FAILED",
              attemptCount: prevAttempts + attempts,
              errorMessage: result.error || "Delivery failed",
              updatedAt: new Date(),
            })
            .where(eq(dailyOpsDeliveryLogsTable.id, logId));

          if (result.tokenExpired && !tokenExpiredNotified) {
            tokenExpiredNotified = true;
            await NotificationService.notifyAdminsAndManagers({
              title: `⚠️ ${ch} Reporting Token Expired`,
              message: `Daily Ops report delivery failed for ${report.reportingDate}: ${result.error}. Please rotate credentials on the server.`,
              type: "SYSTEM",
              priority: "URGENT",
              referenceId: reportId,
              referenceType: "DAILY_OPS_REPORT",
              actionUrl: "/daily-ops",
            });
          }
        }
      }
    }
  }

  const finalStatus =
    failedCount === 0 && sentCount > 0
      ? "SENT"
      : sentCount > 0 && failedCount > 0
      ? "PARTIAL"
      : failedCount > 0
      ? "FAILED"
      : "SKIPPED";

  await db
    .update(dailyOpsReportsTable)
    .set({ deliveryStatus: finalStatus })
    .where(eq(dailyOpsReportsTable.id, reportId));

  if (failedCount > 0 && !tokenExpiredNotified) {
    await NotificationService.notifyAdminsAndManagers({
      title: "⚠️ Daily Operations Report Delivery Issue",
      message: `${failedCount} delivery attempt(s) failed for ${report.reportingDate}. Open Daily Operations Reporting to retry.`,
      type: "SYSTEM",
      priority: "HIGH",
      referenceId: reportId,
      referenceType: "DAILY_OPS_REPORT",
      actionUrl: "/daily-ops",
    }).catch((err) => logger.warn({ err }, "Failed to send delivery failure notification"));
  }

  return { sent: sentCount, failed: failedCount, status: finalStatus };
}
