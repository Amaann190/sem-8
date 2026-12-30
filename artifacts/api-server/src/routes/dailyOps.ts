import { Router } from "express";
import { db } from "@workspace/db";
import {
  dailyOpsReportsTable,
  dailyOpsDeliveryLogsTable,
  dailyOpsRecipientsTable,
  dailyOpsSettingsTable,
  auditLogsTable,
  schedulerLocksTable,
} from "@workspace/db/schema";
import {
  CreateDailyOpsRecipientBody,
  GenerateDailyOpsReportBody,
  TestDailyOpsTelegramBody,
  UpdateDailyOpsRecipientBody,
  UpdateDailyOpsSettingsBody,
} from "@workspace/api-zod";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { logger } from "../lib/logger";
import { isValidTimeZone, todayIST } from "../lib/ist";
import { requirePermission, isManagerRole } from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";
import {
  calculateDailyOpsData,
  generateAndSaveDailySnapshot,
} from "../services/dailyOpsReportService";
import {
  deliverDailyOpsReport,
  isValidE164Phone,
  isValidTelegramChatId,
  defaultTransportSender,
} from "../services/dailyOpsDeliveryService";

const router = Router();

function assertDailyOpsManagementAccess(req: any) {
  const sysRole = String(req.userSystemRole || "").toUpperCase();
  const roleText = String(req.userRoleText || "").toUpperCase();
  const allowed =
    sysRole === "SUPER_ADMIN" ||
    sysRole === "ADMIN" ||
    isManagerRole(sysRole) ||
    isManagerRole(roleText);
  if (!allowed) {
    throw createError(
      "Forbidden: Daily Operations Reporting is restricted to authorized Owner and Management roles.",
      403
    );
  }
}

async function recordAdminAudit(req: any, action: string, details: string) {
  try {
    await db.insert(auditLogsTable).values({
      id: crypto.randomUUID(),
      adminUserId: req.userId || "system",
      adminUserName: req.userName || "Manager",
      targetUserId: req.userId || "system",
      targetUserName: "DailyOpsReporting",
      action,
      details,
    });
  } catch (err) {
    // Non-blocking audit log
    logger.warn({ err, action }, "daily ops audit log write failed");
  }
}

/** 400 for a timezone, date or cutoff the report cannot be computed for (review 5.2-14: no RangeError 500s). */
function assertReportInputs(input: { timezone?: unknown; reportingDate?: unknown; cutoffTime?: unknown }) {
  const { timezone, reportingDate, cutoffTime } = input;
  if (timezone !== undefined && timezone !== null && timezone !== "" && !isValidTimeZone(timezone)) {
    throw createError("Invalid IANA timezone", 400, "INVALID_VALUE", "timezone");
  }
  if (reportingDate !== undefined && reportingDate !== null && reportingDate !== "") {
    const ok =
      typeof reportingDate === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(reportingDate) &&
      new Date(`${reportingDate}T00:00:00Z`).toISOString().slice(0, 10) === reportingDate;
    if (!ok) throw createError("reportingDate must be a valid YYYY-MM-DD date", 400, "INVALID_VALUE", "reportingDate");
  }
  if (cutoffTime !== undefined && cutoffTime !== null && cutoffTime !== "") {
    if (typeof cutoffTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(cutoffTime)) {
      throw createError("cutoffTime must be HH:mm (e.g. 19:00)", 400, "INVALID_VALUE", "cutoffTime");
    }
  }
}

// Middleware: require authentication + management authorization on all Daily Ops routes
router.use(requirePermission("reports.view"));
router.use(tagGuard((req, _res, next) => {
  assertDailyOpsManagementAccess(req);
  next();
}, { kind: "check", name: "dailyOpsManager" }));

// GET /api/daily-ops/live — deterministic live calculation up to cutoff
router.get(
  "/live",
  asyncHandler(async (req, res) => {
    const reportingDate = typeof req.query.reportingDate === "string" ? req.query.reportingDate : undefined;
    const timezone = typeof req.query.timezone === "string" ? req.query.timezone : undefined;
    const employeeId = typeof req.query.employeeId === "string" ? req.query.employeeId : undefined;
    const department = typeof req.query.department === "string" ? req.query.department : undefined;
    const clientId = typeof req.query.clientId === "string" ? req.query.clientId : undefined;
    assertReportInputs({ timezone, reportingDate });

    const data = await calculateDailyOpsData({
      reportingDate,
      timezone,
      triggerType: "MANUAL",
    });

    let employeeMetrics = data.employeeMetrics;
    if (employeeId) {
      employeeMetrics = employeeMetrics.filter((e) => e.employeeId === employeeId);
    }
    if (department) {
      employeeMetrics = employeeMetrics.filter(
        (e) => String(e.department || "").toLowerCase() === department.toLowerCase()
      );
    }

    let clientMetrics = data.clientMetrics;
    if (clientId) {
      clientMetrics = clientMetrics.filter((c) => c.clientId === clientId);
    }

    res.json({
      ...data,
      employeeMetrics,
      clientMetrics,
    });
  })
);

// GET /api/daily-ops/reports — historical immutable snapshots
router.get(
  "/reports",
  asyncHandler(async (req, res) => {
    const fromDate = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
    const toDate = typeof req.query.toDate === "string" ? req.query.toDate : undefined;
    const latestOnly = req.query.latestOnly === "true";

    const conds: any[] = [];
    if (fromDate) conds.push(gte(dailyOpsReportsTable.reportingDate, fromDate));
    if (toDate) conds.push(lte(dailyOpsReportsTable.reportingDate, toDate));
    if (latestOnly) conds.push(eq(dailyOpsReportsTable.isLatest, true));

    const rows = await db
      .select()
      .from(dailyOpsReportsTable)
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(dailyOpsReportsTable.reportingDate), desc(dailyOpsReportsTable.version))
      .limit(60);

    res.json(rows);
  })
);

// GET /api/daily-ops/reports/:id — snapshot details + delivery attempt history
router.get(
  "/reports/:id",
  asyncHandler(async (req, res) => {
    const [report] = await db
      .select()
      .from(dailyOpsReportsTable)
      .where(eq(dailyOpsReportsTable.id, String(req.params.id)));
    if (!report) throw createError("Daily operations report not found", 404);

    const deliveryLogs = await db
      .select()
      .from(dailyOpsDeliveryLogsTable)
      .where(eq(dailyOpsDeliveryLogsTable.reportId, report.id))
      .orderBy(desc(dailyOpsDeliveryLogsTable.createdAt));

    res.json({ report, deliveryLogs });
  })
);

// GET /api/daily-ops/reports/:id/export — export snapshot as JSON or CSV
router.get(
  "/reports/:id/export",
  asyncHandler(async (req, res) => {
    const [report] = await db
      .select()
      .from(dailyOpsReportsTable)
      .where(eq(dailyOpsReportsTable.id, String(req.params.id)));
    if (!report) throw createError("Daily operations report not found", 404);

    const format = String(req.query.format || "json").toLowerCase();
    await recordAdminAudit(req, "DAILY_OPS_REPORT_EXPORTED", `Exported ${report.reportingDate} v${report.version} (${format})`);

    if (format === "csv") {
      const header = "Employee,Department,CompletedToday,InProgress,Pending,Overdue,Blocked,AwaitingApproval\n";
      const lines = (report.employeeMetrics as any[]).map(
        (e) =>
          `"${String(e.employeeName || "").replace(/"/g, '""')}","${String(e.department || "").replace(/"/g, '""')}",${e.completedByEmployeeToday || 0},${e.inProgress || 0},${e.pending || 0},${e.overdue || 0},${e.blocked || 0},${e.awaitingApproval || 0}`
      );
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="daily-ops-${report.reportingDate}-v${report.version}.csv"`
      );
      return res.send(header + lines.join("\n"));
    }

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="daily-ops-${report.reportingDate}-v${report.version}.json"`
    );
    return res.json(report);
  })
);

// POST /api/daily-ops/reports/generate — manual generation or explicit corrected version
router.post(
  "/reports/generate",
  validateBody(GenerateDailyOpsReportBody),
  asyncHandler(async (req, res) => {
    const { reportingDate, timezone, cutoffTime, correctionReason, deliverNow } = req.body || {};
    assertReportInputs({ timezone, reportingDate, cutoffTime });
    const { report } = await generateAndSaveDailySnapshot({
      reportingDate,
      timezone,
      cutoffTime,
      triggerType: correctionReason ? "CORRECTION" : "MANUAL",
      correctionReason: correctionReason || null,
      generatedBy: (req as any).userId || "MANAGER",
    });

    await recordAdminAudit(
      req,
      correctionReason ? "DAILY_OPS_CORRECTION_CREATED" : "DAILY_OPS_REPORT_GENERATED",
      `Generated ${report.reportingDate} v${report.version}${correctionReason ? ` (${correctionReason})` : ""}`
    );

    let deliveryResult: any = null;
    if (deliverNow) {
      deliveryResult = await deliverDailyOpsReport(report.id);
    }

    res.status(201).json({ report, deliveryResult });
  })
);

// POST /api/daily-ops/reports/:id/deliver — deliver or retry failed deliveries
router.post(
  "/reports/:id/deliver",
  asyncHandler(async (req, res) => {
    const reportId = String(req.params.id);
    const result = await deliverDailyOpsReport(reportId);
    await recordAdminAudit(req, "DAILY_OPS_DELIVERY_TRIGGERED", `Triggered delivery for ${reportId}: ${JSON.stringify(result)}`);
    res.json(result);
  })
);

// GET /api/daily-ops/settings
router.get(
  "/settings",
  asyncHandler(async (_req, res) => {
    const [settings] = await db
      .select()
      .from(dailyOpsSettingsTable)
      .where(eq(dailyOpsSettingsTable.id, "default"));
    const [lock] = await db
      .select()
      .from(schedulerLocksTable)
      .where(eq(schedulerLocksTable.lockName, "daily_ops_7pm_report"));

    res.json({
      settings: settings || {
        id: "default",
        timezone: "Asia/Kolkata",
        cutoffTime: "19:00",
        schedulerEnabled: true,
        whatsappEnabled: false,
        telegramEnabled: true,
        sendIndividualToEmployees: false,
        aiSummaryEnabled: false,
      },
      credentialsStatus: {
        telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
        whatsappConfigured: Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
      },
      schedulerState: lock || null,
    });
  })
);

// PATCH /api/daily-ops/settings
router.patch(
  "/settings",
  validateBody(UpdateDailyOpsSettingsBody),
  asyncHandler(async (req, res) => {
    const {
      timezone,
      cutoffTime,
      schedulerEnabled,
      whatsappEnabled,
      telegramEnabled,
      sendIndividualToEmployees,
      aiSummaryEnabled,
      whatsappTemplateName,
      whatsappTemplateLang,
    } = req.body || {};

    if (cutoffTime && !/^\d{2}:\d{2}$/.test(String(cutoffTime))) {
      throw createError("cutoffTime must be HH:mm (e.g. 19:00)", 400);
    }
    if (timezone && !isValidTimeZone(timezone)) {
      throw createError("Invalid IANA timezone", 400);
    }

    const updates: any = { updatedAt: new Date(), updatedBy: (req as any).userId || null };
    if (timezone !== undefined) updates.timezone = String(timezone);
    if (cutoffTime !== undefined) updates.cutoffTime = String(cutoffTime);
    if (schedulerEnabled !== undefined) updates.schedulerEnabled = Boolean(schedulerEnabled);
    if (whatsappEnabled !== undefined) updates.whatsappEnabled = Boolean(whatsappEnabled);
    if (telegramEnabled !== undefined) updates.telegramEnabled = Boolean(telegramEnabled);
    if (sendIndividualToEmployees !== undefined) updates.sendIndividualToEmployees = Boolean(sendIndividualToEmployees);
    if (aiSummaryEnabled !== undefined) updates.aiSummaryEnabled = Boolean(aiSummaryEnabled);
    if (whatsappTemplateName !== undefined) updates.whatsappTemplateName = String(whatsappTemplateName);
    if (whatsappTemplateLang !== undefined) updates.whatsappTemplateLang = String(whatsappTemplateLang);

    const [updated] = await db
      .insert(dailyOpsSettingsTable)
      .values({ id: "default", ...updates })
      .onConflictDoUpdate({
        target: dailyOpsSettingsTable.id,
        set: updates,
      })
      .returning();

    await recordAdminAudit(req, "DAILY_OPS_SETTINGS_UPDATED", JSON.stringify(updates));
    res.json(updated);
  })
);

// Recipients CRUD
router.get(
  "/recipients",
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(dailyOpsRecipientsTable)
      .orderBy(desc(dailyOpsRecipientsTable.createdAt));
    res.json(rows);
  })
);

router.post(
  "/recipients",
  validateBody(CreateDailyOpsRecipientBody),
  asyncHandler(async (req, res) => {
    const {
      name,
      roleLabel = "MANAGER",
      channel = "TELEGRAM",
      telegramChatId,
      whatsappPhone,
      receiveConsolidated = true,
      receiveEmployeeReports = true,
      userId,
    } = req.body || {};

    if (!name || String(name).trim().length < 2) {
      throw createError("Recipient name is required", 400);
    }
    if ((channel === "TELEGRAM" || channel === "BOTH") && !isValidTelegramChatId(telegramChatId)) {
      throw createError("Valid numeric Telegram chat ID is required (e.g. 123456789 or -100...)", 400);
    }
    if ((channel === "WHATSAPP" || channel === "BOTH") && !isValidE164Phone(whatsappPhone)) {
      throw createError("Valid E.164 WhatsApp phone number is required (e.g. +919876543210)", 400);
    }

    const [created] = await db
      .insert(dailyOpsRecipientsTable)
      .values({
        id: crypto.randomUUID(),
        userId: userId || null,
        name: String(name).trim(),
        roleLabel: String(roleLabel),
        channel: String(channel),
        telegramChatId: telegramChatId ? String(telegramChatId).trim() : null,
        whatsappPhone: whatsappPhone ? String(whatsappPhone).trim() : null,
        receiveConsolidated: Boolean(receiveConsolidated),
        receiveEmployeeReports: Boolean(receiveEmployeeReports),
        isActive: true,
        createdBy: (req as any).userId || null,
      })
      .returning();

    await recordAdminAudit(req, "DAILY_OPS_RECIPIENT_ADDED", `Added recipient ${created.name} (${created.channel})`);
    res.status(201).json(created);
  })
);

router.patch(
  "/recipients/:id",
  validateBody(UpdateDailyOpsRecipientBody),
  asyncHandler(async (req, res) => {
    const { isActive, receiveConsolidated, receiveEmployeeReports, telegramChatId, whatsappPhone, channel } =
      req.body || {};
    const updates: any = { updatedAt: new Date() };
    if (isActive !== undefined) updates.isActive = Boolean(isActive);
    if (receiveConsolidated !== undefined) updates.receiveConsolidated = Boolean(receiveConsolidated);
    if (receiveEmployeeReports !== undefined) updates.receiveEmployeeReports = Boolean(receiveEmployeeReports);
    if (channel !== undefined) updates.channel = String(channel);
    if (telegramChatId !== undefined) {
      if (telegramChatId && !isValidTelegramChatId(telegramChatId)) {
        throw createError("Invalid Telegram chat ID", 400);
      }
      updates.telegramChatId = telegramChatId ? String(telegramChatId).trim() : null;
    }
    if (whatsappPhone !== undefined) {
      if (whatsappPhone && !isValidE164Phone(whatsappPhone)) {
        throw createError("Invalid E.164 WhatsApp phone number", 400);
      }
      updates.whatsappPhone = whatsappPhone ? String(whatsappPhone).trim() : null;
    }

    const [updated] = await db
      .update(dailyOpsRecipientsTable)
      .set(updates)
      .where(eq(dailyOpsRecipientsTable.id, String(req.params.id)))
      .returning();
    if (!updated) throw createError("Recipient not found", 404);

    await recordAdminAudit(req, "DAILY_OPS_RECIPIENT_UPDATED", `Updated recipient ${updated.id}`);
    res.json(updated);
  })
);

router.delete(
  "/recipients/:id",
  asyncHandler(async (req, res) => {
    await db.delete(dailyOpsRecipientsTable).where(eq(dailyOpsRecipientsTable.id, String(req.params.id)));
    await recordAdminAudit(req, "DAILY_OPS_RECIPIENT_DELETED", `Deleted recipient ${req.params.id}`);
    res.json({ ok: true });
  })
);

// POST /api/daily-ops/test-telegram — quick test message via AgencyBot
router.post(
  "/test-telegram",
  validateBody(TestDailyOpsTelegramBody, "Valid Telegram chatId is required"),
  asyncHandler(async (req, res) => {
    const { chatId } = req.body || {};
    if (!isValidTelegramChatId(chatId)) {
      throw createError("Valid Telegram chatId is required", 400);
    }
    const result = await defaultTransportSender({
      channel: "TELEGRAM",
      destination: String(chatId).trim(),
      text: "✅ Agency OS Daily Operations Reporting connected successfully via @AgencyBot.",
      reportingDate: todayIST(),
    });
    if (!result.ok) {
      throw createError(result.error || "Telegram test failed", 400);
    }
    res.json({ ok: true, messageId: result.providerMessageId });
  })
);

export default router;
