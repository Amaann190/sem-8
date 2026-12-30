import { Router } from "express";
import { db } from "@workspace/db";
import {
  aiActionBatchesTable,
  aiActionBatchItemsTable,
  aiConversationsTable,
  aiEmployeeProfilesTable,
  aiMemoryTable,
  aiMessagesTable,
  aiSettingsTable,
  aiWorkflowRulesTable,
  auditLogsTable,
  usersTable,
} from "@workspace/db/schema";
import {
  AiOpsChatBody,
  ApproveAiOpsBatchBody,
  CreateAiOpsRuleBody,
  RejectAiOpsBatchBody,
  RollbackAiOpsBatchBody,
  UpdateAiOpsRuleBody,
  UpdateAiOpsSettingsBody,
} from "@workspace/api-zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { asyncHandler } from "../../lib/asyncHandler";
import { createError } from "../../middleware/errorHandler";
import { isManagerRole } from "../../middleware/auth";
import { tagGuard } from "../../middleware/guardMeta";
import { validateBody } from "../../middleware/validate";
import { checkOllamaHealth, getAiSettings } from "./aiProvider";
import {
  approveAndExecuteBatch,
  processAiConversationMessage,
  rollbackBatchExecution,
} from "./aiOrchestrator";
import { profileEvidence, recomputeEmployeeIntelligenceProfiles } from "./employeeIntelligenceService";
import { searchAgencyMemory } from "./aiMemoryService";
import { financeAccessFor, getAiBusinessInsights } from "./aiBusinessIntelligence";
import { evaluateActiveWorkflowRules } from "./aiWorkflowEvaluator";

const router = Router();

function assertAiManager(req: any) {
  const sysRole = String(req.userSystemRole || "").toUpperCase();
  const roleText = String(req.userRoleText || "").toUpperCase();
  const allowed =
    sysRole === "SUPER_ADMIN" ||
    sysRole === "ADMIN" ||
    isManagerRole(sysRole) ||
    isManagerRole(roleText);
  if (!allowed) {
    throw createError("Forbidden: AI Command Centre & Batch Approvals require Manager or Owner authority.", 403);
  }
}

router.get(
  "/status",
  asyncHandler(async (_req, res) => {
    const [ollama, settings, pendingBatches, profiles] = await Promise.all([
      checkOllamaHealth(),
      getAiSettings(),
      db.select().from(aiActionBatchesTable).where(eq(aiActionBatchesTable.status, "PENDING_APPROVAL")),
      db.select().from(aiEmployeeProfilesTable),
    ]);
    res.json({
      ollama,
      settings,
      pendingBatchesCount: pendingBatches.length,
      profilesCount: profiles.length,
      telegramBotConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    });
  })
);

// Every route below this line is for managers only. Add new routes below it.
router.use(tagGuard((req, _res, next) => {
  assertAiManager(req);
  next();
}, { kind: "check", name: "aiManager" }));

router.patch(
  "/settings",
  validateBody(UpdateAiOpsSettingsBody),
  asyncHandler(async (req: any, res) => {
    const {
      killSwitchEnabled,
      shadowModeEnabled,
      activeModel,
      fastModel,
      weightStyle,
      weightWorkload,
      weightQuality,
      weightReliability,
      weightFamiliarity,
    } = req.body || {};

    const updates: any = { updatedAt: new Date(), updatedBy: req.userId || null };
    if (killSwitchEnabled !== undefined) updates.killSwitchEnabled = Boolean(killSwitchEnabled);
    if (shadowModeEnabled !== undefined) updates.shadowModeEnabled = Boolean(shadowModeEnabled);
    if (activeModel !== undefined) updates.activeModel = String(activeModel);
    if (fastModel !== undefined) updates.fastModel = String(fastModel);
    const weights: Record<string, unknown> = { weightStyle, weightWorkload, weightQuality, weightReliability, weightFamiliarity };
    for (const [key, raw] of Object.entries(weights)) {
      if (raw === undefined) continue;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        throw createError(`${key} must be a number between 0 and 100`, 400);
      }
      updates[key] = n;
    }
    for (const [key, raw] of Object.entries({ activeModel, fastModel })) {
      if (raw !== undefined && (typeof raw !== "string" || raw.length > 100)) {
        throw createError(`${key} must be a string of at most 100 characters`, 400);
      }
    }

    const [updated] = await db
      .insert(aiSettingsTable)
      .values({ id: "default", ...updates })
      .onConflictDoUpdate({ target: aiSettingsTable.id, set: updates })
      .returning();

    await db.insert(auditLogsTable).values({
      id: crypto.randomUUID(),
      adminUserId: req.userId || "system",
      targetUserId: req.userId || "system",
      action: "AI_SETTINGS_UPDATED",
      details: JSON.stringify(updates),
    }).catch((err) => logger.warn({ err }, "AI settings audit log write failed"));

    res.json(updated);
  })
);

router.post(
  "/chat",
  validateBody(AiOpsChatBody),
  asyncHandler(async (req: any, res) => {
    const { message, conversationId } = req.body || {};
    if (!message || String(message).trim().length === 0) {
      throw createError("Message is required", 400);
    }

    const result = await processAiConversationMessage({
      channel: "DASHBOARD",
      userId: req.userId,
      userRole: req.userSystemRole || req.userRole || "MANAGER",
      message: String(message).trim(),
      conversationId: conversationId || null,
    });
    res.json(result);
  })
);

router.get(
  "/conversations/:id/messages",
  asyncHandler(async (req: any, res) => {
    const [conv] = await db
      .select({ id: aiConversationsTable.id, userId: aiConversationsTable.userId })
      .from(aiConversationsTable)
      .where(eq(aiConversationsTable.id, String(req.params.id)));
    if (!conv || (conv.userId !== req.userId && String(req.userSystemRole).toUpperCase() !== "SUPER_ADMIN")) {
      throw createError("Conversation not found", 404);
    }
    const msgs = await db
      .select()
      .from(aiMessagesTable)
      .where(eq(aiMessagesTable.conversationId, String(req.params.id)))
      .orderBy(aiMessagesTable.createdAt);
    res.json(msgs);
  })
);

router.get(
  "/batches",
  asyncHandler(async (_req, res) => {
    const batches = await db
      .select()
      .from(aiActionBatchesTable)
      .orderBy(desc(aiActionBatchesTable.createdAt))
      .limit(40);
    const batchIds = batches.map((b) => b.id);
    const allItems = batchIds.length
      ? await db.select().from(aiActionBatchItemsTable).where(inArray(aiActionBatchItemsTable.batchId, batchIds))
      : [];
    const users = await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable);
    const userMap = new Map(users.map((u) => [u.id, u.name]));

    res.json(
      batches.map((b) => ({
        ...b,
        items: allItems
          .filter((it) => it.batchId === b.id)
          .map((it) => ({
            ...it,
            recommendedAssigneeName: it.recommendedAssigneeId ? userMap.get(it.recommendedAssigneeId) || "Unknown" : "Unassigned",
            approvedAssigneeName: it.approvedAssigneeId ? userMap.get(it.approvedAssigneeId) || "Unknown" : null,
          })),
      }))
    );
  })
);

router.post(
  "/batches/:id/approve",
  validateBody(ApproveAiOpsBatchBody),
  asyncHandler(async (req: any, res) => {
    try {
      const result = await approveAndExecuteBatch({
        batchId: String(req.params.id),
        approverUserId: req.userId,
        approverRole: req.userSystemRole || req.userRole || "MANAGER",
        itemOverrides: Array.isArray(req.body?.itemOverrides) ? req.body.itemOverrides : undefined,
      });
      res.json(result);
    } catch (err: any) {
      // Errors raised on purpose (404, 409, 423, ...) keep their own status; anything else stays a 400.
      if (err?.statusCode) throw err;
      const msg = err?.message || "Failed to execute batch";
      const code = msg.includes("Kill Switch") ? 423 : msg.includes("Forbidden") ? 403 : 400;
      throw createError(msg, code);
    }
  })
);

router.post(
  "/batches/:id/reject",
  validateBody(RejectAiOpsBatchBody),
  asyncHandler(async (req: any, res) => {
    const reason = String(req.body?.reason || "Rejected by manager");
    const batchId = String(req.params.id);
    // Only a batch still waiting for approval can be rejected; an EXECUTED batch must be rolled back instead.
    const [updated] = await db
      .update(aiActionBatchesTable)
      .set({ status: "REJECTED", rejectedReason: reason, updatedAt: new Date() })
      .where(and(eq(aiActionBatchesTable.id, batchId), eq(aiActionBatchesTable.status, "PENDING_APPROVAL")))
      .returning();
    if (!updated) {
      const [current] = await db
        .select({ status: aiActionBatchesTable.status })
        .from(aiActionBatchesTable)
        .where(eq(aiActionBatchesTable.id, batchId));
      if (!current) throw createError("Batch not found", 404);
      throw createError(
        current.status === "EXECUTED"
          ? "An executed batch cannot be rejected; roll it back instead"
          : `Batch cannot be rejected from status ${current.status}`,
        409,
        "INVALID_TRANSITION",
        "status",
      );
    }
    res.json(updated);
  })
);

router.post(
  "/batches/:id/rollback",
  validateBody(RollbackAiOpsBatchBody),
  asyncHandler(async (req: any, res) => {
    const reason = String(req.body?.reason || "Manager rollback");
    const result = await rollbackBatchExecution(String(req.params.id), req.userId, reason);
    res.json(result);
  })
);

router.get(
  "/employee-intelligence",
  asyncHandler(async (_req, res) => {
    const profiles = await db.select().from(aiEmployeeProfilesTable);
    const users = await db.select({ id: usersTable.id, name: usersTable.name, role: usersTable.role, department: usersTable.department }).from(usersTable);
    const userMap = new Map(users.map((u) => [u.id, u]));
    res.json(
      profiles.map((p) => ({
        ...p,
        // Added fields (review 5.2-27): the numbers stay, these say whether they rest on real evidence.
        ...(() => {
          const e = profileEvidence(p);
          return { hasQualityData: e.hasQualityData, hasReliabilityData: e.hasReliabilityData, hasData: e.hasQualityData || e.hasReliabilityData };
        })(),
        userName: userMap.get(p.userId)?.name || "Unknown",
        userRole: userMap.get(p.userId)?.role || "Team",
        department: userMap.get(p.userId)?.department || "General",
      }))
    );
  })
);

router.post(
  "/employee-intelligence/recompute",
  asyncHandler(async (_req, res) => {
    const profiles = await recomputeEmployeeIntelligenceProfiles();
    res.json({ recomputed: profiles.length, profiles });
  })
);

router.get(
  "/memory",
  asyncHandler(async (req: any, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const rows = await searchAgencyMemory(q);
    res.json(rows);
  })
);

router.get(
  "/insights",
  asyncHandler(async (req: any, res) => {
    const insights = await getAiBusinessInsights(await financeAccessFor(req.userId));
    res.json(insights);
  })
);

router.get(
  "/rules",
  asyncHandler(async (_req, res) => {
    const rows = await db.select().from(aiWorkflowRulesTable).orderBy(desc(aiWorkflowRulesTable.createdAt));
    res.json(rows);
  })
);

router.post(
  "/rules",
  validateBody(CreateAiOpsRuleBody),
  asyncHandler(async (req: any, res) => {
    const { name, triggerEvent = "DEADLINE_RISK_48H", conditionText, actionText } = req.body || {};
    if (!name || !conditionText || !actionText) {
      throw createError("name, conditionText, and actionText are required", 400);
    }
    const [created] = await db
      .insert(aiWorkflowRulesTable)
      .values({
        id: crypto.randomUUID(),
        name: String(name).trim(),
        triggerEvent: String(triggerEvent),
        conditionText: String(conditionText).trim(),
        actionText: String(actionText).trim(),
        isActive: true,
        createdBy: req.userId || null,
      })
      .returning();
    res.status(201).json(created);
  })
);

router.patch(
  "/rules/:id",
  validateBody(UpdateAiOpsRuleBody),
  asyncHandler(async (req: any, res) => {
    const [updated] = await db
      .update(aiWorkflowRulesTable)
      .set({ isActive: Boolean(req.body?.isActive) })
      .where(eq(aiWorkflowRulesTable.id, String(req.params.id)))
      .returning();
    if (!updated) throw createError("Rule not found", 404);
    res.json(updated);
  })
);

router.post(
  "/rules/evaluate",
  asyncHandler(async (_req, res) => {
    const result = await evaluateActiveWorkflowRules();
    res.json(result);
  })
);

router.delete(
  "/rules/:id",
  asyncHandler(async (req: any, res) => {
    await db.delete(aiWorkflowRulesTable).where(eq(aiWorkflowRulesTable.id, String(req.params.id)));
    res.json({ ok: true });
  })
);

export default router;
