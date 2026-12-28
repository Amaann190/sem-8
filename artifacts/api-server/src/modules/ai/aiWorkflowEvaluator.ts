import { db } from "@workspace/db";
import {
  aiMemoryTable,
  aiWorkflowRulesTable,
  clientsTable,
  contentPostsTable,
  dailyOpsRecipientsTable,
  tasksTable,
} from "@workspace/db/schema";
import { and, eq, gte, isNull, like, lte } from "drizzle-orm";
import { addDays, istDate, todayIST } from "../../lib/ist";
import { logger } from "../../lib/logger";
import { NotificationService } from "../../services/notificationService";
import { defaultTransportSender, isValidTelegramChatId } from "../../services/dailyOpsDeliveryService";

export async function evaluateActiveWorkflowRules(): Promise<{
  evaluatedRules: number;
  alertsTriggered: number;
  details: Array<{ ruleId: string; ruleName: string; matchesCount: number }>;
}> {
  const activeRules = await db
    .select()
    .from(aiWorkflowRulesTable)
    .where(eq(aiWorkflowRulesTable.isActive, true));

  if (activeRules.length === 0) {
    return { evaluatedRules: 0, alertsTriggered: 0, details: [] };
  }

  const now = new Date();
  // IST calendar dates (review 5.2-12): "48 hours" is today plus two days.
  const todayStr = todayIST(now);
  const in48hStr = addDays(todayStr, 2);

  const [posts, tasks, clients, memories] = await Promise.all([
    // Only posts going live in the next two days; not the whole content table.
    db
      .select()
      .from(contentPostsTable)
      .where(and(gte(contentPostsTable.scheduledAt, todayStr), lte(contentPostsTable.scheduledAt, in48hStr))),
    db.select().from(tasksTable).where(isNull(tasksTable.deletedAt)),
    db.select().from(clientsTable).where(isNull(clientsTable.deletedAt)),
    // Only today's alert markers are needed for the once-a-day dedupe.
    db
      .select()
      .from(aiMemoryTable)
      .where(and(eq(aiMemoryTable.sourceType, "WORKFLOW_ALERT"), like(aiMemoryTable.sourceId, `%:${todayStr}`))),
  ]);

  const activeClientIds = new Set(
    clients.filter((c) => !c.status || c.status === "ACTIVE").map((c) => c.id)
  );
  const clientNameMap = new Map(clients.map((c) => [c.id, c.companyName]));

  let alertsTriggered = 0;
  const details: Array<{ ruleId: string; ruleName: string; matchesCount: number }> = [];

  for (const rule of activeRules) {
    const dedupeKey = `${rule.id}:${todayStr}`;
    const alreadyAlertedToday = memories.some((m) => m.sourceId === dedupeKey);

    let matchedLines: string[] = [];
    if (rule.triggerEvent === "DEADLINE_RISK_48H") {
      const riskyPosts = posts.filter(
        (p) =>
          p.clientId &&
          activeClientIds.has(p.clientId) &&
          p.scheduledAt &&
          p.scheduledAt >= todayStr &&
          p.scheduledAt <= in48hStr &&
          !["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED", "POSTED"].includes(String(p.status || ""))
      );
      matchedLines = riskyPosts.slice(0, 10).map(
        (p) => `${p.title || p.contentType} (${clientNameMap.get(p.clientId!) || "Client"}) — Due ${p.scheduledAt}, Status: ${p.status}`
      );
    } else if (rule.triggerEvent === "DAILY_CUTOFF") {
      const overdueTasks = tasks.filter(
        (t) =>
          !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || "")) &&
          t.dueDate &&
          istDate(t.dueDate) < todayStr
      );
      matchedLines = overdueTasks.slice(0, 10).map((t) => `${t.title} (Status: ${t.status})`);
    }

    details.push({ ruleId: rule.id, ruleName: rule.name, matchesCount: matchedLines.length });

    if (matchedLines.length > 0 && !alreadyAlertedToday) {
      alertsTriggered++;
      const message = `⚡ AI Rule Triggered: ${rule.name}\n${matchedLines.map((l) => `• ${l}`).join("\n")}`;

      await NotificationService.notifyAdminsAndManagers({
        title: `⚡ ${rule.name} (${matchedLines.length} item${matchedLines.length === 1 ? "" : "s"})`,
        message: matchedLines.slice(0, 4).join(" | "),
        type: "SYSTEM",
        priority: "HIGH",
        actionUrl: "/ai-command-centre",
      });

      const tgRecipients = await db
        .select()
        .from(dailyOpsRecipientsTable)
        .where(eq(dailyOpsRecipientsTable.isActive, true));
      for (const r of tgRecipients) {
        if ((r.channel === "TELEGRAM" || r.channel === "BOTH") && isValidTelegramChatId(r.telegramChatId)) {
          await defaultTransportSender({
            channel: "TELEGRAM",
            destination: r.telegramChatId!.trim(),
            text: message,
            reportingDate: todayStr,
          }).catch((err) => logger.warn({ err, ruleId: rule.id }, "AI workflow rule telegram alert failed"));
        }
      }

      await db.insert(aiMemoryTable).values({
        id: crypto.randomUUID(),
        sourceType: "WORKFLOW_ALERT",
        sourceId: dedupeKey,
        title: `Rule "${rule.name}" triggered (${todayStr})`,
        content: matchedLines.join("; "),
        tags: ["workflow_rule", rule.triggerEvent],
      });
    }
  }

  return { evaluatedRules: activeRules.length, alertsTriggered, details };
}
