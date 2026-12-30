import { db } from "@workspace/db";
import {
  aiActionBatchesTable,
  aiActionBatchItemsTable,
  aiConversationsTable,
  aiExecutionsTable,
  aiMemoryTable,
  aiMessagesTable,
  aiSettingsTable,
  auditLogsTable,
  clientsTable,
  projectsTable,
  shootsTable,
  taskEventsTable,
  tasksTable,
  usersTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { callLocalAi, getAiSettings } from "./aiProvider";
import { financeAccessFor, getMonthlyBilling } from "./aiBusinessIntelligence";
import { rankEmployeesForDeliverable } from "./employeeIntelligenceService";
import { isManagerRole } from "../../middleware/auth";
import { calculateDailyOpsData } from "../../services/dailyOpsReportService";
import { NotificationService } from "../../services/notificationService";
import { createError } from "../../middleware/errorHandler";
import { logger } from "../../lib/logger";
import { addDays, istDate, monthIST, todayIST } from "../../lib/ist";

export interface OrchestratorInput {
  channel: "DASHBOARD" | "TELEGRAM" | "WHATSAPP";
  externalChatId?: string | null;
  userId: string;
  userRole: string;
  message: string;
  conversationId?: string | null;
}

function isHumanManager(userRole: string): boolean {
  const r = String(userRole || "").toUpperCase();
  return r === "SUPER_ADMIN" || r === "ADMIN" || isManagerRole(r);
}

/**
 * Deterministic Hinglish/English parser so shoot & operational commands work
 * reliably even when Ollama is offline.
 */
function parseOperationalIntentDeterministic(text: string, knownClients: Array<{ id: string; companyName: string }>) {
  const lower = text.toLowerCase();

  // Check approval command
  if (/^(yes,?\s*)?(approve\s*all|assign\s*all|confirm\s*all|haan\s*assign\s*kar\s*do)/i.test(text.trim())) {
    return { intent: "APPROVE_LATEST_BATCH" as const };
  }

  // Check report / delayed / availability / revenue queries
  if (/(today'?s?\s*report|daily\s*report|aaj\s*ka\s*report)/i.test(lower)) {
    return { intent: "QUERY_DAILY_REPORT" as const };
  }
  if (/(what\s+is\s+delayed|overdue|pending\s+deadline|late\s+task)/i.test(lower)) {
    return { intent: "QUERY_DELAYED" as const };
  }
  if (/(who\s+is\s+free|available|koun\s+free|capacity|workload)/i.test(lower)) {
    return { intent: "QUERY_AVAILABILITY" as const };
  }
  if (/(how\s+much\s+did\s+we\s+earn|revenue|income|billing|invoice\s+total)/i.test(lower)) {
    return { intent: "QUERY_REVENUE" as const };
  }

  // Match client name
  const matchedClient = knownClients.find((c) => {
    const cn = c.companyName.trim().toLowerCase();
    return cn.length >= 2 && lower.includes(cn);
  });

  // Extract reels & photos counts (supports English & Hinglish: "6 reels", "six reels", "15 photos")
  const wordToNum: Record<string, number> = {
    one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4,
    five: 5, paanch: 5, six: 6, chhah: 6, seven: 7, saat: 7, eight: 8, aath: 8,
    nine: 9, nau: 9, ten: 10, das: 10, fifteen: 15, pandrah: 15,
  };
  const extractCount = (pattern: RegExp): number => {
    const m = lower.match(pattern);
    if (!m) return 0;
    const raw = m[1];
    return /^\d+$/.test(raw) ? parseInt(raw, 10) : wordToNum[raw] || 0;
  };

  const reelsCount = extractCount(/(\d+|one|ek|two|do|three|teen|four|char|five|paanch|six|chhah|seven|saat|eight|aath|nine|nau|ten|das|fifteen)\s+reels?/i);
  const photosCount = extractCount(/(\d+|one|ek|two|do|three|teen|four|char|five|paanch|six|chhah|seven|saat|eight|aath|nine|nau|ten|das|fifteen|pandrah)\s+photos?/i);
  const isShootMention = /(shoot|shooting|complete|completed|ho\s*gaya|done)/i.test(lower);
  const isAssignMention = /(assign|editing|kaam|allocate|batch|propose)/i.test(lower);

  if (isShootMention || reelsCount > 0 || photosCount > 0 || isAssignMention) {
    return {
      intent: "SHOOT_TO_PRODUCTION" as const,
      clientId: matchedClient?.id || null,
      clientName: matchedClient?.companyName || null,
      reelsCount,
      photosCount,
      shootCompleted: isShootMention,
      wantsAssignment: isAssignMention || reelsCount > 0 || photosCount > 0,
    };
  }

  return { intent: "GENERAL_ASSISTANT" as const, clientId: matchedClient?.id || null, clientName: matchedClient?.companyName || null };
}

export async function processAiConversationMessage(input: OrchestratorInput) {
  const settings = await getAiSettings();

  // Load or create conversation
  let conv: any = null;
  if (input.conversationId) {
    const [found] = await db
      .select()
      .from(aiConversationsTable)
      .where(eq(aiConversationsTable.id, input.conversationId));
    // A caller can only continue their own conversation; anything else starts a fresh one.
    conv = found && found.userId === input.userId ? found : null;
  } else if (input.externalChatId) {
    const [found] = await db
      .select()
      .from(aiConversationsTable)
      .where(
        and(
          eq(aiConversationsTable.channel, input.channel),
          eq(aiConversationsTable.externalChatId, input.externalChatId)
        )
      )
      .orderBy(desc(aiConversationsTable.lastMessageAt))
      .limit(1);
    conv = found;
  }

  if (!conv) {
    const [created] = await db
      .insert(aiConversationsTable)
      .values({
        id: crypto.randomUUID(),
        channel: input.channel,
        externalChatId: input.externalChatId || null,
        userId: input.userId,
        lastMessageAt: new Date(),
      })
      .returning();
    conv = created;
  }

  // Save inbound user message
  await db.insert(aiMessagesTable).values({
    id: crypto.randomUUID(),
    conversationId: conv.id,
    role: "user",
    content: input.message,
  });

  const activeClients = await db
    .select({ id: clientsTable.id, companyName: clientsTable.companyName, status: clientsTable.status })
    .from(clientsTable)
    .where(isNull(clientsTable.deletedAt));

  // Try local Ollama for structured intent extraction if available; fallback deterministically
  let parsed: any = parseOperationalIntentDeterministic(input.message, activeClients);
  let providerUsed = "deterministic_fallback";
  let modelUsed = "deterministic-rules-v1";
  let latencyMs = 0;

  const aiResp = await callLocalAi({
    fast: true,
    jsonMode: true,
    timeoutMs: process.env.NODE_ENV === "test" ? 2000 : 12000,
    systemPrompt: `You are Agency OS AI COO. Extract JSON intent from English/Hindi/Hinglish agency messages.
Known clients: ${activeClients.map((c) => c.companyName).join(", ")}.
Return JSON: { "intent": "SHOOT_TO_PRODUCTION" | "APPROVE_LATEST_BATCH" | "QUERY_DAILY_REPORT" | "QUERY_DELAYED" | "QUERY_AVAILABILITY" | "QUERY_REVENUE" | "GENERAL_ASSISTANT", "clientName": string|null, "reelsCount": number, "photosCount": number, "shootCompleted": boolean }`,
    userPrompt: input.message,
  });

  if (aiResp) {
    providerUsed = aiResp.providerUsed;
    modelUsed = aiResp.modelUsed;
    latencyMs = aiResp.latencyMs;
    try {
      const llmJson = JSON.parse(aiResp.text);
      if (llmJson?.intent) {
        const matched = llmJson.clientName
          ? activeClients.find((c) => c.companyName.toLowerCase().includes(String(llmJson.clientName).toLowerCase()))
          : null;
        parsed = {
          ...parsed,
          ...llmJson,
          clientId: matched?.id || parsed.clientId || null,
          clientName: matched?.companyName || parsed.clientName || null,
          reelsCount: Number(llmJson.reelsCount ?? parsed.reelsCount ?? 0),
          photosCount: Number(llmJson.photosCount ?? parsed.photosCount ?? 0),
        };
      }
    } catch {
      // Keep deterministic parse
    }
  }

  let replyText = "";
  let createdBatch: any = null;

  // Carry forward client context across turns
  const effectiveClientId = parsed.clientId || conv.activeClientId || null;
  const effectiveClient = activeClients.find((c) => c.id === effectiveClientId) || null;

  if (parsed.intent === "APPROVE_LATEST_BATCH") {
    if (!isHumanManager(input.userRole)) {
      replyText = "⛔ Only authorized Managers or Owners can approve AI assignment batches.";
    } else if (settings.killSwitchEnabled) {
      replyText = "🛑 AI Kill Switch is active. All AI write executions are paused.";
    } else {
      const [pending] = await db
        .select()
        .from(aiActionBatchesTable)
        .where(eq(aiActionBatchesTable.status, "PENDING_APPROVAL"))
        .orderBy(desc(aiActionBatchesTable.createdAt))
        .limit(1);

      if (!pending) {
        replyText = "No pending AI assignment batches found to approve.";
      } else {
        const execResult = await approveAndExecuteBatch({
          batchId: pending.id,
          approverUserId: input.userId,
          approverRole: input.userRole,
        });
        replyText = `✅ Approved & Executed Batch ${pending.batchCode} (${pending.title}): ${execResult.createdTaskIds.length} task(s) created and assigned.`;
      }
    }
  } else if (parsed.intent === "QUERY_DAILY_REPORT") {
    const report = await calculateDailyOpsData();
    replyText = report.consolidatedText;
  } else if (parsed.intent === "QUERY_DELAYED") {
    const report = await calculateDailyOpsData();
    const items = report.agencyMetrics.overdueTaskItems || [];
    replyText =
      items.length === 0
        ? "✅ No overdue tasks right now!"
        : `⏰ ${items.length} Overdue Task(s):\n` +
          items.slice(0, 10).map((t: any) => `• ${t.title} (${t.assigneeName})`).join("\n");
  } else if (parsed.intent === "QUERY_AVAILABILITY") {
    const candidates = await rankEmployeesForDeliverable({ deliverableType: "REEL" });
    const free = candidates.filter((c) => !c.onLeave && c.utilizationPct < 75).slice(0, 6);
    replyText =
      free.length === 0
        ? "All team members are currently at high capacity or on leave."
        : "👥 Available Team Capacity:\n" +
          free.map((c) => `• ${c.name} (${c.role}) — ${c.utilizationPct}% load, ${c.activeAssignments} active tasks`).join("\n");
  } else if (parsed.intent === "QUERY_REVENUE") {
    if (!isHumanManager(input.userRole)) {
      replyText = "⛔ Finance metrics are restricted to authorized Management roles.";
    } else if (!(await financeAccessFor(input.userId)).invoices) {
      replyText = "⛔ You need invoice access to see billing figures.";
    } else {
      const billing = await getMonthlyBilling();
      const totals = Object.entries(billing.byCurrency)
        .map(([currency, total]) => `${currency === "INR" ? "₹" : `${currency} `}${total.toLocaleString("en-IN")}`)
        .join(" + ") || "₹0";
      replyText = `💰 Billing for ${billing.month}: ${totals} across ${billing.count} issued invoice(s).`;
    }
  } else if (parsed.intent === "SHOOT_TO_PRODUCTION") {
    if (!effectiveClient) {
      replyText = "Which client is this shoot for? Please mention the client name (e.g. Acme Dental, Sunrise Cafe).";
    } else if (settings.killSwitchEnabled) {
      replyText = "🛑 AI Kill Switch is enabled. Production proposal creation is currently paused.";
    } else {
      // Locate active project & latest shoot for this client
      const [project] = await db
        .select()
        .from(projectsTable)
        .where(and(eq(projectsTable.clientId, effectiveClient.id), isNull(projectsTable.deletedAt)))
        .orderBy(desc(projectsTable.createdAt))
        .limit(1);

      // The shoot being reported is the latest one that has happened: never a cancelled or a future one.
      const today = todayIST();
      const clientShoots = await db
        .select()
        .from(shootsTable)
        .where(eq(shootsTable.clientId, effectiveClient.id))
        .orderBy(desc(shootsTable.shootDate));
      const shoot = clientShoots.find((s) => s.status !== "CANCELLED" && s.shootDate.slice(0, 10) <= today);

      const reels = parsed.reelsCount || 0;
      const photos = parsed.photosCount || 0;

      if (reels === 0 && photos === 0) {
        await db
          .update(aiConversationsTable)
          .set({ activeClientId: effectiveClient.id, activeProjectId: project?.id || null, activeShootId: shoot?.id || null })
          .where(eq(aiConversationsTable.id, conv.id));

        replyText = `Recorded context for **${effectiveClient.companyName}**${project ? ` (${project.name})` : ""}. How many reels and photos were captured?`;
      } else {
        // Rank real employees using evidence-backed Creative Intelligence
        const [reelCandidates, photoCandidates] = await Promise.all([
          rankEmployeesForDeliverable({ deliverableType: "REEL", clientId: effectiveClient.id }),
          rankEmployeesForDeliverable({ deliverableType: "PHOTO", clientId: effectiveClient.id }),
        ]);

        const topReelEditors = reelCandidates.filter((c) => !c.onLeave).slice(0, 2);
        const topPhotoEditor = photoCandidates.find((c) => !c.onLeave) || reelCandidates[0];

        const batchCode = `AO-${new Date().getFullYear()}-${String(Math.floor(100 + Math.random() * 900))}`;
        const batchStatus = settings.shadowModeEnabled ? "SHADOW_LOGGED" : "PENDING_APPROVAL";

        const [batch] = await db
          .insert(aiActionBatchesTable)
          .values({
            id: crypto.randomUUID(),
            batchCode,
            conversationId: conv.id,
            clientId: effectiveClient.id,
            projectId: project?.id || null,
            shootId: shoot?.id || null,
            title: `${effectiveClient.companyName} · Post-Shoot Production`,
            summary: `${reels} reel(s) and ${photos > 0 ? "1 photo retouching batch (" + photos + " photos)" : "0 photo tasks"} proposed.`,
            status: batchStatus,
            proposedByUserId: input.userId,
            shadowMode: Boolean(settings.shadowModeEnabled),
            idempotencyKey: `batch-${conv.id}-${Date.now()}`,
          })
          .returning();

        const itemsToInsert: any[] = [];
        const defaultDueStr = addDays(todayIST(), 3);

        for (let i = 1; i <= reels; i++) {
          const picked = topReelEditors[(i - 1) % Math.max(1, topReelEditors.length)];
          itemsToInsert.push({
            id: crypto.randomUUID(),
            batchId: batch.id,
            itemType: "CREATE_TASK",
            title: `${effectiveClient.companyName} — Reel ${String(i).padStart(2, "0")} Editing`,
            description: `Post-shoot edit for ${effectiveClient.companyName}${shoot ? ` (Shoot: ${shoot.title} on ${shoot.shootDate})` : ""}.`,
            deliverableType: "REEL",
            recommendedAssigneeId: picked?.userId || null,
            approvedAssigneeId: picked?.userId || null,
            matchScore: picked?.score || 0,
            matchReasons: { reasons: picked?.reasons || [], evidence: picked?.evidence || {} },
            dueDate: defaultDueStr,
            status: "PENDING",
          });
        }

        if (photos > 0) {
          itemsToInsert.push({
            id: crypto.randomUUID(),
            batchId: batch.id,
            itemType: "CREATE_TASK",
            title: `${effectiveClient.companyName} — Photo Selection & Retouching (${photos} photos)`,
            description: `Select, color-correct, and export ${photos} captured photos for ${effectiveClient.companyName}.`,
            deliverableType: "PHOTO",
            recommendedAssigneeId: topPhotoEditor?.userId || null,
            approvedAssigneeId: topPhotoEditor?.userId || null,
            matchScore: topPhotoEditor?.score || 0,
            matchReasons: { reasons: topPhotoEditor?.reasons || [], evidence: topPhotoEditor?.evidence || {} },
            dueDate: defaultDueStr,
            status: "PENDING",
          });
        }

        if (itemsToInsert.length > 0) {
          await db.insert(aiActionBatchItemsTable).values(itemsToInsert);
        }

        await db
          .update(aiConversationsTable)
          .set({
            activeClientId: effectiveClient.id,
            activeProjectId: project?.id || null,
            activeShootId: shoot?.id || null,
            lastMessageAt: new Date(),
          })
          .where(eq(aiConversationsTable.id, conv.id));

        createdBatch = { ...batch, items: itemsToInsert };
        const userMap = new Map(reelCandidates.map((c) => [c.userId, c.name]));

        replyText = [
          `🎬 **AI Production Proposal (${batch.batchCode})** — **${effectiveClient.companyName}**`,
          `• Deliverables: ${reels} Reel(s)${photos > 0 ? `, ${photos} Photo(s)` : ""}`,
          ...(shoot ? [`• Shoot: ${shoot.title} (${shoot.shootDate})${shoot.status === "COMPLETED" ? "" : ", marked completed when approved"}`] : []),
          `• Status: ${settings.shadowModeEnabled ? "SHADOW MODE (Logged only, execution disabled)" : "Awaiting Manager Approval"}`,
          ``,
          `Proposed Assignments:`,
          ...itemsToInsert.map(
            (it) =>
              `• ${it.title} → **${userMap.get(it.recommendedAssigneeId) || "Unassigned"}** (Match: ${it.matchScore}/100, Due: ${it.dueDate})`
          ),
          ``,
          settings.shadowModeEnabled
            ? `ℹ️ Shadow mode is active. Review in AI Assignment Studio.`
            : `Reply **"Approve all"** or review in **AI Assignment Studio** to execute.`,
        ].join("\n");
      }
    }
  } else {
    replyText =
      "I'm your Agency OS AI COO. You can ask me:\n" +
      "• \"Acme Dental shoot done, 6 reels and 15 photos, assign editing\"\n" +
      "• \"Approve all\" (to execute pending assignment batch)\n" +
      "• \"Who is free tomorrow?\" / \"What is delayed?\" / \"Send me today's report\"";
  }

  // Save assistant reply
  await db.insert(aiMessagesTable).values({
    id: crypto.randomUUID(),
    conversationId: conv.id,
    role: "assistant",
    content: replyText,
    intent: parsed.intent,
    extractedPayload: parsed,
    modelUsed,
    providerUsed,
    latencyMs,
  });

  return {
    conversationId: conv.id,
    intent: parsed.intent,
    reply: replyText,
    batch: createdBatch,
    providerUsed,
    modelUsed,
  };
}

/**
 * Atomically approve & execute an AI Action Batch inside a DB transaction.
 * Enforces: human manager authority, kill switch, shadow mode block, idempotency, and zero partial execution.
 */
export async function approveAndExecuteBatch(params: {
  batchId: string;
  approverUserId: string;
  approverRole: string;
  itemOverrides?: Array<{ itemId: string; assigneeId?: string | null; status?: "APPROVED" | "REJECTED" }>;
}) {
  const settings = await getAiSettings();
  if (settings.killSwitchEnabled) {
    throw createError("AI Kill Switch is active: execution is locked.", 423);
  }
  if (!isHumanManager(params.approverRole)) {
    throw createError("Forbidden: Only authorized human Managers or Owners can approve AI batches.", 403);
  }

  const [batch] = await db
    .select()
    .from(aiActionBatchesTable)
    .where(eq(aiActionBatchesTable.id, params.batchId));
  if (!batch) throw createError("AI Action Batch not found", 404);
  if (batch.shadowMode || batch.status === "SHADOW_LOGGED") {
    throw createError("Shadow Mode batches are read-only observations and cannot be executed.", 409);
  }
  if (batch.status === "EXECUTED") {
    const [existingExec] = await db
      .select()
      .from(aiExecutionsTable)
      .where(eq(aiExecutionsTable.batchId, batch.id));
    return {
      batch,
      createdTaskIds: existingExec?.createdTaskIds || [],
      idempotentReplay: true,
    };
  }
  if (batch.status !== "PENDING_APPROVAL") {
    throw createError(`Batch cannot be approved from status ${batch.status}`, 409);
  }

  const items = await db
    .select()
    .from(aiActionBatchItemsTable)
    .where(eq(aiActionBatchItemsTable.batchId, batch.id));

  const overrideMap = new Map((params.itemOverrides || []).map((o) => [o.itemId, o]));
  const execKey = `exec-${batch.id}-v${batch.version}`;

  const createdTaskIds: string[] = [];
  // What this call created: its own outbox keys and the real assignees (after overrides), for the notifications.
  const outboxKeys: string[] = [];
  const assigned: Array<{ assigneeId: string; title: string }> = [];
  let replayedInsideTx = false;

  await db.transaction(async (tx) => {
    // Lock the batch and re-read its status: two concurrent approvals serialise here, the second one replays.
    const [locked] = await tx
      .select({ status: aiActionBatchesTable.status })
      .from(aiActionBatchesTable)
      .where(eq(aiActionBatchesTable.id, batch.id))
      .for("update");
    if (!locked || locked.status !== "PENDING_APPROVAL") {
      if (locked?.status === "EXECUTED") {
        replayedInsideTx = true;
        return;
      }
      throw createError(`Batch cannot be approved from status ${locked?.status ?? "(missing)"}`, 409);
    }

    // Check idempotency inside transaction
    const [existingExec] = await tx
      .select()
      .from(aiExecutionsTable)
      .where(eq(aiExecutionsTable.idempotencyKey, execKey));
    if (existingExec && existingExec.status === "COMPLETED") {
      replayedInsideTx = true;
      return;
    }

    const [execRow] = await tx
      .insert(aiExecutionsTable)
      .values({
        id: crypto.randomUUID(),
        batchId: batch.id,
        idempotencyKey: execKey,
        status: "RUNNING",
        actorId: params.approverUserId,
      })
      .returning();

    for (const item of items) {
      const ov = overrideMap.get(item.id);
      if (ov?.status === "REJECTED") {
        await tx
          .update(aiActionBatchItemsTable)
          .set({ status: "REJECTED" })
          .where(eq(aiActionBatchItemsTable.id, item.id));
        continue;
      }

      const finalAssigneeId = ov?.assigneeId !== undefined ? ov.assigneeId : (item.approvedAssigneeId || item.recommendedAssigneeId);
      if (finalAssigneeId) {
        const [u] = await tx.select({ id: usersTable.id, isActive: usersTable.isActive }).from(usersTable).where(eq(usersTable.id, finalAssigneeId));
        if (!u || !u.isActive) {
          throw createError(`Assignee ${finalAssigneeId} is inactive or missing`, 400);
        }
      }

      const [newTask] = await tx
        .insert(tasksTable)
        .values({
          id: crypto.randomUUID(),
          title: item.title,
          description: item.description,
          status: "TODO",
          priority: "MEDIUM",
          projectId: batch.projectId || null,
          assigneeId: finalAssigneeId || null,
          dueDate: item.dueDate ? new Date(item.dueDate) : null,
          approvalStatus: "APPROVED",
          approvedBy: params.approverUserId,
          approvedAt: new Date(),
          createdBy: params.approverUserId,
          estimatedHours: item.deliverableType === "REEL" ? 3 : 2,
        })
        .returning();

      createdTaskIds.push(newTask.id);

      await tx.insert(taskEventsTable).values({
        id: crypto.randomUUID(),
        taskId: newTask.id,
        eventType: "CREATED",
        actorId: params.approverUserId,
        toStatus: "TODO",
        toAssigneeId: finalAssigneeId || null,
        metadata: { aiBatchId: batch.id, batchCode: batch.batchCode },
      });

      await tx
        .update(aiActionBatchItemsTable)
        .set({
          approvedAssigneeId: finalAssigneeId || null,
          status: "EXECUTED",
          createdTaskId: newTask.id,
        })
        .where(eq(aiActionBatchItemsTable.id, item.id));

      if (finalAssigneeId) {
        const outboxKey = `outbox-${execKey}-${newTask.id}`;
        outboxKeys.push(outboxKey);
        assigned.push({ assigneeId: finalAssigneeId, title: item.title });
        await tx.insert(workflowOutboxTable).values({
          id: crypto.randomUUID(),
          eventType: "AI_TASK_ASSIGNED",
          entityType: "TASK",
          entityId: newTask.id,
          payload: { taskId: newTask.id, assigneeId: finalAssigneeId, title: newTask.title, batchCode: batch.batchCode },
          status: "PENDING",
          idempotencyKey: outboxKey,
        });
      }
    }

    // The shoot is completed only now, and its earlier status is kept so a rollback can restore it.
    let completedShoot: { shootId: string; previousShootStatus: string } | null = null;
    if (batch.shootId) {
      const [shoot] = await tx.select({ status: shootsTable.status }).from(shootsTable).where(eq(shootsTable.id, batch.shootId)).for("update");
      if (shoot && !["COMPLETED", "CANCELLED"].includes(shoot.status)) {
        await tx.update(shootsTable).set({ status: "COMPLETED", updatedAt: new Date() }).where(eq(shootsTable.id, batch.shootId));
        completedShoot = { shootId: batch.shootId, previousShootStatus: shoot.status };
      }
    }

    await tx
      .update(aiExecutionsTable)
      .set({
        status: "COMPLETED",
        createdTaskIds,
        completedAt: new Date(),
      })
      .where(eq(aiExecutionsTable.id, execRow.id));

    await tx
      .update(aiActionBatchesTable)
      .set({
        status: "EXECUTED",
        approvedByUserId: params.approverUserId,
        executedAt: new Date(),
        executionSummary: { createdTaskCount: createdTaskIds.length, createdTaskIds, ...completedShoot },
        updatedAt: new Date(),
      })
      .where(eq(aiActionBatchesTable.id, batch.id));

    await tx.insert(auditLogsTable).values({
      id: crypto.randomUUID(),
      adminUserId: params.approverUserId,
      targetUserId: params.approverUserId,
      action: "AI_BATCH_EXECUTED",
      details: `Executed AI batch ${batch.batchCode} (${createdTaskIds.length} tasks created)`,
    });

    await tx.insert(aiMemoryTable).values({
      id: crypto.randomUUID(),
      sourceType: "DECISION",
      sourceId: batch.id,
      clientId: batch.clientId,
      title: `Executed ${batch.batchCode}: ${batch.title}`,
      content: `Approved by manager ${params.approverUserId}. Created ${createdTaskIds.length} task(s).`,
      tags: ["batch_execution", "production"],
      createdBy: params.approverUserId,
    });
  });

  if (replayedInsideTx) {
    const [existingExec] = await db.select().from(aiExecutionsTable).where(eq(aiExecutionsTable.batchId, batch.id));
    return { batch, createdTaskIds: existingExec?.createdTaskIds || [], idempotentReplay: true };
  }

  // Best-effort outbox notifications (failure never rolls back executed tasks). Only THIS batch's rows are
  // marked PROCESSED (review 5.2-13); rows of other batches that are still pending stay untouched.
  try {
    for (const a of assigned) {
      await NotificationService.createNotification({
        userId: a.assigneeId,
        title: `🤖 New Production Task Assigned (${batch.batchCode})`,
        message: a.title,
        type: "TASK",
        priority: "MEDIUM",
        actionUrl: "/tasks",
        createdBy: params.approverUserId,
      });
    }
    if (outboxKeys.length > 0) {
      await db
        .update(workflowOutboxTable)
        .set({ status: "PROCESSED", processedAt: new Date() })
        .where(
          and(
            eq(workflowOutboxTable.status, "PENDING"),
            eq(workflowOutboxTable.eventType, "AI_TASK_ASSIGNED"),
            inArray(workflowOutboxTable.idempotencyKey, outboxKeys),
          ),
        );
    }
  } catch (err) {
    logger.warn({ err, batchId: batch.id }, "AI batch notifications failed after execution");
  }

  return { batchId: batch.id, createdTaskIds, idempotentReplay: false };
}

/**
 * Rollback an executed AI batch cleanly while preserving immutable audit history.
 */
export async function rollbackBatchExecution(batchId: string, actorId: string, reason: string) {
  await db.transaction(async (tx) => {
    // Lock the batch row and check the status inside the transaction (two rollbacks must not both run).
    const [batch] = await tx.select().from(aiActionBatchesTable).where(eq(aiActionBatchesTable.id, batchId)).for("update");
    if (!batch) throw createError("Batch not found", 404);
    if (batch.status !== "EXECUTED") throw createError("Only EXECUTED batches can be rolled back", 409);

    const items = await tx.select().from(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, batchId));

    // The real status of each task right now, so the audit trail does not claim every task was TODO.
    const taskIds = items.map((it) => it.createdTaskId).filter((id): id is string => Boolean(id));
    const tasks = taskIds.length
      ? await tx.select({ id: tasksTable.id, status: tasksTable.status }).from(tasksTable).where(and(inArray(tasksTable.id, taskIds), isNull(tasksTable.deletedAt)))
      : [];
    const previousStatus = new Map(tasks.map((t) => [t.id, t.status]));

    for (const it of items) {
      if (it.createdTaskId) {
        await tx
          .update(tasksTable)
          .set({ status: "CANCELLED", deletedAt: new Date(), updatedAt: new Date(), updatedBy: actorId })
          .where(eq(tasksTable.id, it.createdTaskId));
        await tx.insert(taskEventsTable).values({
          id: crypto.randomUUID(),
          taskId: it.createdTaskId,
          eventType: "STATUS_CHANGED",
          actorId,
          fromStatus: previousStatus.get(it.createdTaskId) ?? null,
          toStatus: "CANCELLED",
          metadata: { rollbackBatchId: batchId, reason },
        });
      }
      await tx
        .update(aiActionBatchItemsTable)
        .set({ status: "ROLLED_BACK" })
        .where(eq(aiActionBatchItemsTable.id, it.id));
    }

    const done = (batch.executionSummary ?? {}) as { shootId?: string; previousShootStatus?: string };
    if (done.shootId && done.previousShootStatus) {
      await tx.update(shootsTable).set({ status: done.previousShootStatus, updatedAt: new Date() }).where(eq(shootsTable.id, done.shootId));
    }

    await tx
      .update(aiActionBatchesTable)
      .set({
        status: "ROLLED_BACK",
        rejectedReason: reason,
        updatedAt: new Date(),
      })
      .where(eq(aiActionBatchesTable.id, batchId));

    await tx.insert(auditLogsTable).values({
      id: crypto.randomUUID(),
      adminUserId: actorId,
      targetUserId: actorId,
      action: "AI_BATCH_ROLLED_BACK",
      reason,
      details: `Rolled back AI batch ${batch.batchCode}`,
    });
  });

  return { ok: true, batchId };
}
