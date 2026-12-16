import { describe, expect, it, afterAll, beforeAll } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import {
  aiActionBatchesTable,
  aiActionBatchItemsTable,
  aiExecutionsTable,
  aiSettingsTable,
  approvalRequestsTable,
  clientsTable,
  contentIdeasTable,
  contentPostsTable,
  ideaReferencesTable,
  projectsTable,
  taskEventsTable,
  tasksTable,
  usersTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";
import { bearer, createUser, createRoot } from "../security/helpers";

/**
 * Phase 5 operations batch (review 5.2-7, 5.2-8, 5.2-13, 5.2-27): approvals, ideation state machine and locking,
 * AI batch approve/reject/rollback, and "insufficient data" instead of invented scores.
 */
describe("Phase 5 ops: approvals, ideation, AI batches, intelligence", () => {
  let admin: { id: string; token: string };
  let ideator: Awaited<ReturnType<typeof createUser>>;
  let approver: Awaited<ReturnType<typeof createUser>>;
  let otherManager: Awaited<ReturnType<typeof createUser>>;
  let clientId = "";
  const ideaIds: string[] = [];
  const approvalIds: string[] = [];
  const taskIds: string[] = [];
  const postIds: string[] = [];
  const projectIds: string[] = [];

  async function newIdea(status = "DRAFT", extra: Record<string, unknown> = {}) {
    const [idea] = await db
      .insert(contentIdeasTable)
      .values({
        clientId,
        month: "2027-02",
        title: `Phase5 idea ${crypto.randomBytes(3).toString("hex")}`,
        mainConcept: "Concept",
        contentType: "REEL",
        status,
        createdBy: ideator.id,
        assignedIdeatorId: ideator.id,
        ...extra,
      })
      .returning();
    ideaIds.push(idea.id);
    return idea;
  }

  beforeAll(async () => {
    admin = await getTestAdmin();
    ideator = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", allowedModules: ["ideation", "approvals"], name: "P5 Ideator" });
    approver = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["approvals", "ideation"], name: "P5 Approver" });
    otherManager = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["approvals", "ideation"], name: "P5 Other" });
    const [c] = await db.insert(clientsTable).values({ companyName: "Phase5 Ops Client", status: "ACTIVE" }).returning();
    clientId = c.id;
  });

  afterAll(async () => {
    await db.update(aiSettingsTable).set({ killSwitchEnabled: false, shadowModeEnabled: false }).where(eq(aiSettingsTable.id, "default")).catch(() => {});
    if (approvalIds.length) await db.delete(approvalRequestsTable).where(inArray(approvalRequestsTable.id, approvalIds)).catch(() => {});
    if (ideaIds.length) {
      await db.delete(approvalRequestsTable).where(inArray(approvalRequestsTable.entityId, ideaIds)).catch(() => {});
      await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.entityId, ideaIds)).catch(() => {});
    }
    if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)).catch(() => {});
    if (ideaIds.length) await db.delete(contentIdeasTable).where(inArray(contentIdeasTable.id, ideaIds)).catch(() => {});
    if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
    if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds)).catch(() => {});
  });

  // ─── 5.2-7 approvals ───────────────────────────────────────────────────────

  describe("approvals (5.2-7)", () => {
    it("validates entity references and approver on create", async () => {
      const body = { entityType: "IDEATION", entityId: crypto.randomUUID(), title: "Ghost idea" };
      const missing = await request(app).post("/api/approvals").set(bearer(ideator.token)).send(body);
      expect(missing.status).toBe(404);

      const badType = await request(app).post("/api/approvals").set(bearer(ideator.token)).send({ ...body, entityType: "NOPE" });
      expect(badType.status).toBe(400);

      const noConsumer = await request(app).post("/api/approvals").set(bearer(ideator.token)).send({ ...body, entityType: "EXPENSE" });
      expect(noConsumer.status).toBe(400);
      expect(noConsumer.body.error.code).toBe("UNSUPPORTED_ENTITY_TYPE");

      const idea = await newIdea("SUBMITTED_FOR_REVIEW");
      const ghostApprover = await request(app)
        .post("/api/approvals")
        .set(bearer(ideator.token))
        .send({ entityType: "IDEATION", entityId: idea.id, title: "x", approverId: crypto.randomUUID() });
      expect(ghostApprover.status).toBe(400);
    });

    it("only the assigned approver can decide, and approving applies the decision to the idea", async () => {
      const idea = await newIdea("SUBMITTED_FOR_REVIEW");
      const created = await request(app)
        .post("/api/approvals")
        .set(bearer(ideator.token))
        .send({ entityType: "IDEATION", entityId: idea.id, title: "Approve me", approverId: approver.id });
      expect(created.status).toBe(201);
      approvalIds.push(created.body.id);

      // a second open request for the same entity is a duplicate
      const dup = await request(app)
        .post("/api/approvals")
        .set(bearer(ideator.token))
        .send({ entityType: "IDEATION", entityId: idea.id, title: "again" });
      expect(dup.status).toBe(409);

      const wrong = await request(app)
        .post(`/api/approvals/${created.body.id}/decide`)
        .set(bearer(otherManager.token))
        .send({ decision: "APPROVED" });
      expect(wrong.status).toBe(403);
      const [stillPending] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, idea.id));
      expect(stillPending.status).toBe("SUBMITTED_FOR_REVIEW");

      const ok = await request(app)
        .post(`/api/approvals/${created.body.id}/decide`)
        .set(bearer(approver.token))
        .send({ decision: "APPROVED", comment: "Go" });
      expect(ok.status).toBe(200);
      expect(ok.body.status).toBe("APPROVED");

      const [after] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, idea.id));
      expect(after.status).toBe("READY_FOR_PRODUCTION");
      expect(after.linkedContentPostId).toBeTruthy();
      expect(after.linkedTaskId).toBeTruthy();
      postIds.push(after.linkedContentPostId!);
      taskIds.push(after.linkedTaskId!);

      const outbox = await db
        .select()
        .from(workflowOutboxTable)
        .where(and(eq(workflowOutboxTable.entityId, idea.id), eq(workflowOutboxTable.eventType, "APPROVAL_APPROVED")));
      expect(outbox).toHaveLength(1);
      expect(outbox[0].status).toBe("PROCESSED");
    });

    it("rejecting from the approval centre rejects the idea; an idea that is not reviewable rolls the decision back", async () => {
      const idea = await newIdea("UNDER_REVIEW");
      const created = await request(app)
        .post("/api/approvals")
        .set(bearer(ideator.token))
        .send({ entityType: "IDEATION", entityId: idea.id, title: "Reject me" });
      expect(created.status).toBe(201);
      approvalIds.push(created.body.id);

      const rej = await request(app)
        .post(`/api/approvals/${created.body.id}/decide`)
        .set(bearer(approver.token))
        .send({ decision: "REJECTED", comment: "Off brand" });
      expect(rej.status).toBe(200);
      const [rejected] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, idea.id));
      expect(rejected.status).toBe("REJECTED");
      expect(rejected.rejectionReason).toBe("Off brand");

      // A DRAFT idea cannot be approved: 409 and the approval row stays PENDING (nothing half applied).
      const draft = await newIdea("DRAFT");
      const [row] = await db
        .insert(approvalRequestsTable)
        .values({ entityType: "IDEATION", entityId: draft.id, title: "stale", requesterId: ideator.id })
        .returning();
      approvalIds.push(row.id);
      const bad = await request(app)
        .post(`/api/approvals/${row.id}/decide`)
        .set(bearer(approver.token))
        .send({ decision: "APPROVED" });
      expect(bad.status).toBe(409);
      const [unchanged] = await db.select().from(approvalRequestsTable).where(eq(approvalRequestsTable.id, row.id));
      expect(unchanged.status).toBe("PENDING");
    });

    it("applies a TASK approval to the task", async () => {
      const [task] = await db
        .insert(tasksTable)
        .values({ title: "Needs sign-off", approvalStatus: "PENDING", requestedBy: ideator.id })
        .returning();
      taskIds.push(task.id);
      const created = await request(app)
        .post("/api/approvals")
        .set(bearer(ideator.token))
        .send({ entityType: "TASK", entityId: task.id, title: "Task sign-off" });
      expect(created.status).toBe(201);
      approvalIds.push(created.body.id);
      const dec = await request(app)
        .post(`/api/approvals/${created.body.id}/decide`)
        .set(bearer(approver.token))
        .send({ decision: "REJECTED", comment: "Not now" });
      expect(dec.status).toBe(200);
      const [after] = await db.select().from(tasksTable).where(eq(tasksTable.id, task.id));
      expect(after.approvalStatus).toBe("REJECTED");
      expect(after.rejectionReason).toBe("Not now");
    });

    it("an ideation review done from the ideation screen closes the pending approval request", async () => {
      const idea = await newIdea("DRAFT");
      await db.insert(ideaReferencesTable).values({ ideaId: idea.id, type: "URL", url: "https://example.com/ref" });
      const submit = await request(app).post(`/api/ideation/ideas/${idea.id}/submit`).set(bearer(ideator.token));
      expect(submit.status).toBe(200);
      const [pending] = await db
        .select()
        .from(approvalRequestsTable)
        .where(and(eq(approvalRequestsTable.entityId, idea.id), eq(approvalRequestsTable.entityType, "IDEATION")));
      expect(pending.status).toBe("PENDING");

      const review = await request(app)
        .post(`/api/ideation/ideas/${idea.id}/review`)
        .set(bearer(approver.token))
        .send({ action: "CHANGES_REQUESTED", comment: "Tighter hook" });
      expect(review.status).toBe(200);
      const [closed] = await db.select().from(approvalRequestsTable).where(eq(approvalRequestsTable.id, pending.id));
      expect(closed.status).toBe("CHANGES_REQUESTED");
      expect(closed.decidedBy).toBe(approver.id);
    });
  });

  // ─── 5.2-8 ideation ────────────────────────────────────────────────────────

  describe("ideation (5.2-8)", () => {
    it("edits are only allowed while the idea is a draft or sent back", async () => {
      const idea = await newIdea("SUBMITTED_FOR_REVIEW");
      const blocked = await request(app).patch(`/api/ideation/ideas/${idea.id}`).set(bearer(admin.token)).send({ title: "Sneaky edit" });
      expect(blocked.status).toBe(409);

      const draft = await newIdea("DRAFT");
      const ok = await request(app).patch(`/api/ideation/ideas/${draft.id}`).set(bearer(admin.token)).send({ title: "Fine edit", contentType: "CAROUSEL" });
      expect(ok.status).toBe(200);
      expect(ok.body.title).toBe("Fine edit");

      const badType = await request(app).patch(`/api/ideation/ideas/${draft.id}`).set(bearer(admin.token)).send({ contentType: "BALLOON" });
      expect(badType.status).toBe(400);
      const badDate = await request(app).patch(`/api/ideation/ideas/${draft.id}`).set(bearer(admin.token)).send({ proposedDate: "2027-13-45" });
      expect(badDate.status).toBe(400);
      const badUser = await request(app).patch(`/api/ideation/ideas/${draft.id}`).set(bearer(admin.token)).send({ reviewerId: crypto.randomUUID() });
      expect(badUser.status).toBe(400);
    });

    it("review needs a reviewable status and a valid state move", async () => {
      const draft = await newIdea("DRAFT");
      const approveDraft = await request(app).post(`/api/ideation/ideas/${draft.id}/review`).set(bearer(admin.token)).send({ action: "APPROVED" });
      expect(approveDraft.status).toBe(409);

      const rejected = await newIdea("REJECTED");
      const approveRejected = await request(app).post(`/api/ideation/ideas/${rejected.id}/review`).set(bearer(admin.token)).send({ action: "APPROVED" });
      expect(approveRejected.status).toBe(409);

      const reopenDraft = await request(app).post(`/api/ideation/ideas/${draft.id}/review`).set(bearer(admin.token)).send({ action: "REOPEN", comment: "why" });
      expect(reopenDraft.status).toBe(409);
    });

    it("two concurrent approvals create exactly one content post and one task", async () => {
      const idea = await newIdea("SUBMITTED_FOR_REVIEW", { assignedIdeatorId: ideator.id, createdBy: ideator.id });
      const root2 = await createRoot();
      const [a, b] = await Promise.all([
        request(app).post(`/api/ideation/ideas/${idea.id}/review`).set(bearer(admin.token)).send({ action: "APPROVED" }),
        request(app).post(`/api/ideation/ideas/${idea.id}/review`).set(bearer(root2.token)).send({ action: "APPROVED" }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);

      const [after] = await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, idea.id));
      expect(after.status).toBe("READY_FOR_PRODUCTION");
      const posts = await db.select({ id: contentPostsTable.id }).from(contentPostsTable).where(eq(contentPostsTable.title, idea.title));
      expect(posts).toHaveLength(1);
      postIds.push(...posts.map((p) => p.id));
      const tasks = await db.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.title, `[Produce REEL] ${idea.title}`));
      expect(tasks).toHaveLength(1);
      taskIds.push(...tasks.map((t) => t.id));
    });

    it("picks the same project every time: the oldest open one", async () => {
      const [closed] = await db
        .insert(projectsTable)
        .values({ name: "P5 closed first", clientId, status: "COMPLETED", createdAt: new Date("2026-01-01T00:00:00Z") })
        .returning();
      const [openOld] = await db
        .insert(projectsTable)
        .values({ name: "P5 open old", clientId, status: "IN_PROGRESS", createdAt: new Date("2026-02-01T00:00:00Z") })
        .returning();
      const [openNew] = await db
        .insert(projectsTable)
        .values({ name: "P5 open new", clientId, status: "IN_PROGRESS", createdAt: new Date("2026-03-01T00:00:00Z") })
        .returning();
      projectIds.push(closed.id, openOld.id, openNew.id);

      const idea = await newIdea("SUBMITTED_FOR_REVIEW");
      const res = await request(app).post(`/api/ideation/ideas/${idea.id}/review`).set(bearer(admin.token)).send({ action: "APPROVED" });
      expect(res.status).toBe(200);
      const [task] = await db.select().from(tasksTable).where(eq(tasksTable.id, res.body.linkedTaskId));
      expect(task.projectId).toBe(openOld.id);
      taskIds.push(task.id);
      postIds.push(res.body.linkedContentPostId);
    });
  });

  // ─── 5.2-13 AI batches ─────────────────────────────────────────────────────

  describe("AI batches (5.2-13)", () => {
    const batchIds: string[] = [];
    const outboxKeys: string[] = [];

    async function makeBatch(status: string, assigneeId: string | null) {
      const [batch] = await db
        .insert(aiActionBatchesTable)
        .values({ batchCode: `P5-${crypto.randomBytes(3).toString("hex")}`, title: "P5 batch", status, clientId })
        .returning();
      batchIds.push(batch.id);
      const [item] = await db
        .insert(aiActionBatchItemsTable)
        .values({ batchId: batch.id, title: "P5 item", recommendedAssigneeId: assigneeId, approvedAssigneeId: assigneeId })
        .returning();
      return { batch, item };
    }

    afterAll(async () => {
      for (const id of batchIds) {
        const items = await db.select().from(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, id));
        for (const it of items) if (it.createdTaskId) {
          await db.delete(taskEventsTable).where(eq(taskEventsTable.taskId, it.createdTaskId)).catch(() => {});
          await db.delete(tasksTable).where(eq(tasksTable.id, it.createdTaskId)).catch(() => {});
        }
        await db.delete(aiExecutionsTable).where(eq(aiExecutionsTable.batchId, id)).catch(() => {});
        await db.delete(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, id)).catch(() => {});
        await db.delete(aiActionBatchesTable).where(eq(aiActionBatchesTable.id, id)).catch(() => {});
      }
      if (outboxKeys.length) await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.idempotencyKey, outboxKeys)).catch(() => {});
    });

    it("approve marks only this batch's outbox rows PROCESSED; reject refuses an EXECUTED batch; rollback records the real status", async () => {
      // an unrelated pending AI_TASK_ASSIGNED row that must stay pending
      const foreignKey = `p5-foreign-${crypto.randomUUID()}`;
      outboxKeys.push(foreignKey);
      await db.insert(workflowOutboxTable).values({
        eventType: "AI_TASK_ASSIGNED",
        entityType: "TASK",
        entityId: crypto.randomUUID(),
        status: "PENDING",
        idempotencyKey: foreignKey,
      });

      const { batch } = await makeBatch("PENDING_APPROVAL", ideator.id);
      const approve = await request(app).post(`/api/ai-ops/batches/${batch.id}/approve`).set(bearer(admin.token)).send({});
      expect(approve.status).toBe(200);
      expect(approve.body.createdTaskIds).toHaveLength(1);
      const taskId = approve.body.createdTaskIds[0] as string;

      const [foreign] = await db.select().from(workflowOutboxTable).where(eq(workflowOutboxTable.idempotencyKey, foreignKey));
      expect(foreign.status).toBe("PENDING");
      const own = await db.select().from(workflowOutboxTable).where(eq(workflowOutboxTable.entityId, taskId));
      expect(own).toHaveLength(1);
      expect(own[0].status).toBe("PROCESSED");

      // reject on an executed batch: 409, status untouched
      const reject = await request(app).post(`/api/ai-ops/batches/${batch.id}/reject`).set(bearer(admin.token)).send({ reason: "too late" });
      expect(reject.status).toBe(409);
      const [still] = await db.select().from(aiActionBatchesTable).where(eq(aiActionBatchesTable.id, batch.id));
      expect(still.status).toBe("EXECUTED");

      const ghost = await request(app).post(`/api/ai-ops/batches/${crypto.randomUUID()}/reject`).set(bearer(admin.token)).send({});
      expect(ghost.status).toBe(404);

      // the task moved on before the rollback: the audit event must say IN_PROGRESS, not TODO
      await db.update(tasksTable).set({ status: "IN_PROGRESS" }).where(eq(tasksTable.id, taskId));
      const rb = await request(app).post(`/api/ai-ops/batches/${batch.id}/rollback`).set(bearer(admin.token)).send({ reason: "mistake" });
      expect(rb.status).toBe(200);
      const events = await db.select().from(taskEventsTable).where(and(eq(taskEventsTable.taskId, taskId), eq(taskEventsTable.toStatus, "CANCELLED")));
      expect(events).toHaveLength(1);
      expect(events[0].fromStatus).toBe("IN_PROGRESS");

      const rb2 = await request(app).post(`/api/ai-ops/batches/${batch.id}/rollback`).set(bearer(admin.token)).send({ reason: "again" });
      expect(rb2.status).toBe(409);
      const missing = await request(app).post(`/api/ai-ops/batches/${crypto.randomUUID()}/rollback`).set(bearer(admin.token)).send({});
      expect(missing.status).toBe(404);
    });

    it("a PENDING_APPROVAL batch can be rejected once, then not approved", async () => {
      const { batch } = await makeBatch("PENDING_APPROVAL", null);
      const rej = await request(app).post(`/api/ai-ops/batches/${batch.id}/reject`).set(bearer(admin.token)).send({ reason: "no" });
      expect(rej.status).toBe(200);
      expect(rej.body.status).toBe("REJECTED");
      const again = await request(app).post(`/api/ai-ops/batches/${batch.id}/reject`).set(bearer(admin.token)).send({ reason: "no" });
      expect(again.status).toBe(409);
      const approve = await request(app).post(`/api/ai-ops/batches/${batch.id}/approve`).set(bearer(admin.token)).send({});
      expect(approve.status).toBe(409);
    });

    it("two concurrent approvals create the tasks once", async () => {
      const { batch } = await makeBatch("PENDING_APPROVAL", ideator.id);
      const [a, b] = await Promise.all([
        request(app).post(`/api/ai-ops/batches/${batch.id}/approve`).set(bearer(admin.token)).send({}),
        request(app).post(`/api/ai-ops/batches/${batch.id}/approve`).set(bearer(admin.token)).send({}),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const items = await db.select().from(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, batch.id));
      expect(items.filter((i) => i.createdTaskId)).toHaveLength(1);
      expect([a.body.idempotentReplay, b.body.idempotentReplay].sort()).toEqual([false, true]);
    });
  });

  // ─── 5.2-27 intelligence + performance ─────────────────────────────────────

  describe("insufficient data instead of invented scores (5.2-27)", () => {
    it("employee intelligence: a user with no work has no quality or reliability score, flagged hasData false", async () => {
      const fresh = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Fresh Hire" });
      const rec = await request(app).post("/api/ai-ops/employee-intelligence/recompute").set(bearer(admin.token)).send({});
      expect(rec.status).toBe(200);
      const list = await request(app).get("/api/ai-ops/employee-intelligence").set(bearer(admin.token));
      expect(list.status).toBe(200);
      const mine = (list.body as any[]).find((p) => p.userId === fresh.id);
      expect(mine).toBeTruthy();
      expect(mine.hasData).toBe(false);
      expect(mine.hasQualityData).toBe(false);
      expect(mine.hasReliabilityData).toBe(false);
      // numbers stay numbers for the UI, but they are zero, never the old 65 / 75 defaults
      expect(mine.qualityScore).toBe(0);
      expect(mine.deadlineReliabilityPct).toBe(0);
    });

    it("performance: no activity gives no score and grade N/A; lateness does not come from updatedAt", async () => {
      const emp = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Quiet Employee" });
      const res0 = await request(app).get("/api/performance/monthly?month=2027-03").set(bearer(admin.token));
      expect(res0.status).toBe(200);
      const quiet = (res0.body.employees as any[]).find((e) => e.employeeId === emp.id);
      expect(quiet.overallScore).toBeNull();
      expect(quiet.hasData).toBe(false);
      expect(quiet.grade).toBe("N/A");
      expect(quiet.metrics.workScore).toBeNull();
      expect(quiet.metrics.attendanceScore).toBeNull();
      expect(quiet.strengths).toEqual([]);

      // a DONE task past its due date but with no completion event: updatedAt must not turn it into "delayed"
      const [task] = await db
        .insert(tasksTable)
        .values({
          title: "P5 finished task",
          assigneeId: emp.id,
          status: "DONE",
          dueDate: new Date("2027-03-05T10:00:00Z"),
          createdAt: new Date("2027-03-01T10:00:00Z"),
          updatedAt: new Date("2027-03-20T10:00:00Z"),
        })
        .returning();
      taskIds.push(task.id);
      const res1 = await request(app).get("/api/performance/monthly?month=2027-03").set(bearer(admin.token));
      const row = (res1.body.employees as any[]).find((e) => e.employeeId === emp.id);
      expect(row.completed).toBe(1);
      expect(row.delayed).toBe(0);
      expect(row.completedOnTime).toBe(0);
      expect(row.completedUnverified).toBe(1);
      expect(row.overallScore).not.toBeNull();

      // with a real completion event after the due date it is counted late
      await db.insert(taskEventsTable).values({
        taskId: task.id,
        eventType: "STATUS_CHANGED",
        toStatus: "DONE",
        occurredAt: new Date("2027-03-09T10:00:00Z"),
      });
      const res2 = await request(app).get("/api/performance/monthly?month=2027-03").set(bearer(admin.token));
      const row2 = (res2.body.employees as any[]).find((e) => e.employeeId === emp.id);
      expect(row2.delayed).toBe(1);
      expect(row2.completedUnverified).toBe(0);
    });
  });
});
