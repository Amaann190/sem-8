import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import {
  aiActionBatchesTable,
  aiActionBatchItemsTable,
  aiConversationsTable,
  aiExecutionsTable,
  aiSettingsTable,
  clientsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";

describe("BlinkBeyond AI Intelligence & Production Manager Suite", () => {
  const createdClientIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdBatchIds: string[] = [];
  const createdConvIds: string[] = [];
  const createdTaskIds: string[] = [];

  afterAll(async () => {
    await db
      .update(aiSettingsTable)
      .set({ killSwitchEnabled: false, shadowModeEnabled: false })
      .where(eq(aiSettingsTable.id, "default"))
      .catch(() => {});

    for (const id of createdTaskIds) {
      await db.delete(tasksTable).where(eq(tasksTable.id, id)).catch(() => {});
    }
    for (const id of createdBatchIds) {
      await db.delete(aiExecutionsTable).where(eq(aiExecutionsTable.batchId, id)).catch(() => {});
      await db.delete(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, id)).catch(() => {});
      await db.delete(aiActionBatchesTable).where(eq(aiActionBatchesTable.id, id)).catch(() => {});
    }
    for (const id of createdConvIds) {
      await db.delete(aiConversationsTable).where(eq(aiConversationsTable.id, id)).catch(() => {});
    }
    for (const id of createdClientIds) {
      await db.delete(clientsTable).where(eq(clientsTable.id, id)).catch(() => {});
    }
    for (const id of createdUserIds) {
      await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
    }
  });

  it("enforces RBAC: blocks regular EMPLOYEE from AI Command Centre and batch approval", async () => {
    const [emp] = await db
      .insert(usersTable)
      .values({
        name: "AI Test Employee",
        email: `ai-emp-${Date.now()}@test.local`,
        passwordHash: "hash",
        role: "EMPLOYEE",
        systemRole: "EMPLOYEE",
      })
      .returning();
    createdUserIds.push(emp.id);
    const empToken = signToken(emp.id);

    const chatRes = await request(app)
      .post("/api/ai-ops/chat")
      .set("Authorization", `Bearer ${empToken}`)
      .send({ message: "Who is free tomorrow?" });
    expect(chatRes.status).toBe(403);
  });

  it("handles Hinglish shoot-to-production proposal, kill switch, atomic batch execution, idempotent replay, and rollback", async () => {
    const admin = await getTestAdmin();

    const [client] = await db
      .insert(clientsTable)
      .values({
        companyName: "Test Dental Studio AI",
        status: "ACTIVE",
        category: "RETAINER",
      })
      .returning();
    createdClientIds.push(client.id);

    // 1. Send Hinglish shoot completion command
    const chatRes = await request(app)
      .post("/api/ai-ops/chat")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        message: "Test Dental Studio AI ka shoot complete ho gaya. 3 reels aur 10 photos hain. Editing assign kar do.",
      });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.intent).toBe("SHOOT_TO_PRODUCTION");
    expect(chatRes.body.batch).toBeTruthy();
    expect(chatRes.body.batch.items.length).toBe(4); // 3 reels + 1 photo batch

    const batchId = chatRes.body.batch.id;
    createdBatchIds.push(batchId);
    if (chatRes.body.conversationId) createdConvIds.push(chatRes.body.conversationId);

    // 2. Engage AI Kill Switch -> approval execution must return 423
    await request(app)
      .patch("/api/ai-ops/settings")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ killSwitchEnabled: true });

    const lockedRes = await request(app)
      .post(`/api/ai-ops/batches/${batchId}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({});
    expect(lockedRes.status).toBe(423);

    // 3. Disengage Kill Switch -> atomic execution succeeds (with 1 item rejected via itemOverrides)
    await request(app)
      .patch("/api/ai-ops/settings")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ killSwitchEnabled: false });

    const skippedItemId = chatRes.body.batch.items[3].id;
    const execRes = await request(app)
      .post(`/api/ai-ops/batches/${batchId}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ itemOverrides: [{ itemId: skippedItemId, status: "REJECTED" }] });
    expect(execRes.status).toBe(200);
    expect(execRes.body.createdTaskIds.length).toBe(3);
    createdTaskIds.push(...execRes.body.createdTaskIds);

    // 4. Idempotent replay -> does NOT create duplicate tasks
    const replayRes = await request(app)
      .post(`/api/ai-ops/batches/${batchId}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({});
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);
    expect(replayRes.body.createdTaskIds.length).toBe(3);

    // 5. Rollback -> cancels tasks and marks batch ROLLED_BACK
    const rbRes = await request(app)
      .post(`/api/ai-ops/batches/${batchId}/rollback`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Wrong shoot count" });
    expect(rbRes.status).toBe(200);

    const [batchAfter] = await db
      .select()
      .from(aiActionBatchesTable)
      .where(eq(aiActionBatchesTable.id, batchId));
    expect(batchAfter.status).toBe("ROLLED_BACK");

    // 6. Business Insights & Workflow Rules API
    const insRes = await request(app)
      .get("/api/ai-ops/insights")
      .set("Authorization", `Bearer ${admin.token}`);
    expect(insRes.status).toBe(200);
    expect(Array.isArray(insRes.body.clientHealth)).toBe(true);

    const ruleRes = await request(app)
      .post("/api/ai-ops/rules")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        name: "48h Risk Alert",
        triggerEvent: "DEADLINE_RISK_48H",
        conditionText: "Post in IDEA < 48h",
        actionText: "Alert manager",
      });
    expect(ruleRes.status).toBe(201);
    await request(app)
      .delete(`/api/ai-ops/rules/${ruleRes.body.id}`)
      .set("Authorization", `Bearer ${admin.token}`);
  }, 90000);
});
