import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import { usersTable, leaveRequestsTable, approvalRequestsTable, clientsTable, contentIdeasTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { getTestAdmin } from "../test-helper";

describe("Phase 1: RBAC, Session Revocation, Self-Approval & Optimistic Concurrency", () => {
  const createdUserIds: string[] = [];
  const createdLeaveIds: string[] = [];
  const createdApprovalIds: string[] = [];

  afterAll(async () => {
    for (const id of createdApprovalIds) {
      await db.delete(approvalRequestsTable).where(eq(approvalRequestsTable.id, id)).catch(() => {});
    }
    for (const id of createdLeaveIds) {
      await db.delete(leaveRequestsTable).where(eq(leaveRequestsTable.id, id)).catch(() => {});
    }
    for (const id of createdUserIds) {
      await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
    }
  });

  async function createTempUser(overrides: Partial<typeof usersTable.$inferInsert>) {
    const id = crypto.randomUUID();
    const [u] = await db
      .insert(usersTable)
      .values({
        id,
        name: "Phase1 Test User",
        email: `phase1_${id.slice(0, 8)}@test.local`,
        password: "hashed-password",
        role: "MANAGER",
        systemRole: "MANAGER",
        allowedModules: ["leaves", "tasks", "approvals"],
        isActive: true,
        tokenVersion: 1,
        ...overrides,
      })
      .returning();
    createdUserIds.push(u.id);
    return u;
  }

  it("blocks a manager from approving their own leave request", async () => {
    const manager = await createTempUser({ systemRole: "MANAGER", role: "MANAGER" });
    const managerToken = signToken(manager.id, manager.tokenVersion);

    const leaveId = crypto.randomUUID();
    await db.insert(leaveRequestsTable).values({
      id: leaveId,
      userId: manager.id,
      type: "CASUAL",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      reason: "Self-approval test",
      status: "PENDING",
    });
    createdLeaveIds.push(leaveId);

    const res = await request(app)
      .post(`/api/leaves/${leaveId}/approve`)
      .set("Authorization", `Bearer ${managerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/own leave/i);
  });

  it("blocks self-approval and enforces optimistic concurrency & idempotency in Approval Centre", async () => {
    const requester = await createTempUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", allowedModules: ["approvals"] });
    const approver1 = await createTempUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["approvals"] });
    const approver2 = await createTempUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["approvals"] });

    const reqToken = signToken(requester.id, requester.tokenVersion);
    const app1Token = signToken(approver1.id, approver1.tokenVersion);
    const app2Token = signToken(approver2.id, approver2.tokenVersion);

    // 1. Create approval request idempotently (phase 5: the entity must exist, so seed a real idea first)
    const [ideaClient] = await db.insert(clientsTable).values({ companyName: "Approvals Test Client", status: "ACTIVE" }).returning();
    const [idea] = await db
      .insert(contentIdeasTable)
      .values({ clientId: ideaClient.id, month: "2027-01", title: "Approval test idea", status: "SUBMITTED_FOR_REVIEW", createdBy: requester.id, assignedIdeatorId: requester.id })
      .returning();
    const idemKey = `test-idem-${crypto.randomUUID()}`;
    const createRes1 = await request(app)
      .post("/api/approvals")
      .set("Authorization", `Bearer ${reqToken}`)
      .send({
        entityType: "IDEATION",
        entityId: idea.id,
        title: "January Reel 01 Ideation",
        approverId: approver1.id,
        idempotencyKey: idemKey,
      });
    expect(createRes1.status).toBe(201);
    const approvalId = createRes1.body.id;
    createdApprovalIds.push(approvalId);

    const createRes2 = await request(app)
      .post("/api/approvals")
      .set("Authorization", `Bearer ${reqToken}`)
      .send({
        entityType: "IDEATION",
        entityId: crypto.randomUUID(),
        title: "January Reel 01 Ideation",
        approverId: approver1.id,
        idempotencyKey: idemKey,
      });
    expect(createRes2.status).toBe(200);
    expect(createRes2.body.id).toBe(approvalId);

    // 2. Requester cannot self-approve
    const selfRes = await request(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set("Authorization", `Bearer ${reqToken}`)
      .send({ decision: "APPROVED", expectedVersion: 1 });
    expect([403]).toContain(selfRes.status);

    // 3. Approver 1 approves with version 1
    const approveRes = await request(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set("Authorization", `Bearer ${app1Token}`)
      .send({ decision: "APPROVED", comment: "Looks great", expectedVersion: 1, idempotencyKey: "dec-1" });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe("APPROVED");
    expect(approveRes.body.version).toBe(2);

    // 4. Approver 2 attempting stale decision with expectedVersion 1 gets 409 Conflict
    const staleRes = await request(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set("Authorization", `Bearer ${app2Token}`)
      .send({ decision: "REJECTED", expectedVersion: 1 });
    expect(staleRes.status).toBe(409);

    // 5. Re-sending the same idempotencyKey returns cached result cleanly
    const replayRes = await request(app)
      .post(`/api/approvals/${approvalId}/decide`)
      .set("Authorization", `Bearer ${app1Token}`)
      .send({ decision: "APPROVED", expectedVersion: 1, idempotencyKey: "dec-1" });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.status).toBe("APPROVED");
  }, 20000);

  it("revokes old JWT sessions immediately when user permissions change and blocks self-escalation", async () => {
    const admin = await getTestAdmin();
    const target = await createTempUser({
      systemRole: "EMPLOYEE",
      role: "EMPLOYEE",
      allowedModules: ["tasks", "users"],
    });
    const oldToken = signToken(target.id, target.tokenVersion);

    // Old token works initially
    const beforeRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${oldToken}`);
    expect(beforeRes.status).toBe(200);

    // Target user cannot grant themselves extra modules
    const selfEscalateRes = await request(app)
      .patch(`/api/users/${target.id}`)
      .set("Authorization", `Bearer ${oldToken}`)
      .send({ allowedModules: ["tasks", "finance", "users"] });
    expect(selfEscalateRes.status).toBe(403);

    // Admin updates target's permissions -> bumps tokenVersion
    const adminUpdateRes = await request(app)
      .patch(`/api/users/${target.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ allowedModules: ["tasks"] });
    expect(adminUpdateRes.status).toBe(200);

    // Old JWT token is now immediately rejected with 401
    const afterRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${oldToken}`);
    expect(afterRes.status).toBe(401);
  }, 20000);
});
