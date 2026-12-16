import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import {
  clientsTable,
  usersTable,
  monthlyContentPlansTable,
  contentIdeasTable,
  contentPostsTable,
  tasksTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { getTestAdmin } from "../test-helper";

describe("Phase 2: Content Ideation Management, Reference Gating & Monthly Planning", () => {
  let tempClientId = "";
  let tempIdeatorId = "";
  let tempIdeaId = "";
  let createdPostId = "";
  let createdTaskId = "";
  let createdPlanId = "";

  afterAll(async () => {
    if (createdTaskId) await db.delete(tasksTable).where(eq(tasksTable.id, createdTaskId)).catch(() => {});
    if (createdPostId) await db.delete(contentPostsTable).where(eq(contentPostsTable.id, createdPostId)).catch(() => {});
    if (tempIdeaId) await db.delete(contentIdeasTable).where(eq(contentIdeasTable.id, tempIdeaId)).catch(() => {});
    if (createdPlanId) await db.delete(monthlyContentPlansTable).where(eq(monthlyContentPlansTable.id, createdPlanId)).catch(() => {});
    if (tempClientId) await db.delete(clientsTable).where(eq(clientsTable.id, tempClientId)).catch(() => {});
    if (tempIdeatorId) await db.delete(usersTable).where(eq(usersTable.id, tempIdeatorId)).catch(() => {});
  });

  it("enforces mandatory references before submission, blocks self-approval, and promotes approved ideas to production", async () => {
    const admin = await getTestAdmin();

    // Setup temp client & ideator
    const [client] = await db
      .insert(clientsTable)
      .values({ companyName: "Ideation Test Client", status: "ACTIVE" })
      .returning();
    tempClientId = client.id;

    const [ideator] = await db
      .insert(usersTable)
      .values({
        name: "Ideation Specialist Test",
        email: `ideator_${crypto.randomUUID().slice(0, 8)}@test.local`,
        password: "hashed-password",
        role: "EMPLOYEE",
        systemRole: "EMPLOYEE",
        allowedModules: ["ideation"],
        isActive: true,
        tokenVersion: 1,
      })
      .returning();
    tempIdeatorId = ideator.id;
    const ideatorToken = signToken(ideator.id, ideator.tokenVersion);

    // 1. Set monthly plan target
    const planRes = await request(app)
      .post("/api/ideation/plans")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        clientId: tempClientId,
        month: "2027-01",
        targets: { REEL: 8, STATIC_POST: 6, CAROUSEL: 4, STORY: 12 },
      });
    expect([200, 201]).toContain(planRes.status);
    createdPlanId = planRes.body.id;

    // 2. Ideator creates draft idea without references
    const draftRes = await request(app)
      .post("/api/ideation/ideas")
      .set("Authorization", `Bearer ${ideatorToken}`)
      .send({
        clientId: tempClientId,
        planId: createdPlanId,
        month: "2027-01",
        contentType: "REEL",
        title: "January Reel 01 — Founder Story",
        mainConcept: "60s behind-the-scenes founder story with dynamic captions.",
        proposedDate: "2027-01-10",
      });
    expect(draftRes.status).toBe(201);
    tempIdeaId = draftRes.body.id;

    // 3. Submitting without references is blocked with 400
    const blockedSubmit = await request(app)
      .post(`/api/ideation/ideas/${tempIdeaId}/submit`)
      .set("Authorization", `Bearer ${ideatorToken}`);
    expect(blockedSubmit.status).toBe(400);
    expect(blockedSubmit.body.error.message).toMatch(/references/i);

    // 4. Attach Instagram reference
    const refRes = await request(app)
      .post(`/api/ideation/ideas/${tempIdeaId}/references`)
      .set("Authorization", `Bearer ${ideatorToken}`)
      .send({
        type: "INSTAGRAM",
        title: "Reference Reel",
        url: "https://instagram.com/reel/example123",
      });
    expect(refRes.status).toBe(201);

    // 5. Submit now succeeds
    const submitRes = await request(app)
      .post(`/api/ideation/ideas/${tempIdeaId}/submit`)
      .set("Authorization", `Bearer ${ideatorToken}`);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.status).toBe("SUBMITTED_FOR_REVIEW");

    // 6. Ideator cannot approve their own idea
    const selfApproveRes = await request(app)
      .post(`/api/ideation/ideas/${tempIdeaId}/review`)
      .set("Authorization", `Bearer ${ideatorToken}`)
      .send({ action: "APPROVED" });
    expect(selfApproveRes.status).toBe(403);

    // 7. Admin approves -> promotes to READY_FOR_PRODUCTION & creates content_post + task
    const approveRes = await request(app)
      .post(`/api/ideation/ideas/${tempIdeaId}/review`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ action: "APPROVED", comment: "Strong hook, ready for production" });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe("READY_FOR_PRODUCTION");
    expect(approveRes.body.linkedContentPostId).toBeTruthy();
    expect(approveRes.body.linkedTaskId).toBeTruthy();
    createdPostId = approveRes.body.linkedContentPostId;
    createdTaskId = approveRes.body.linkedTaskId;

    // 8. Overview reflects 30 planned (8+6+4+12), 1 productionReady, 0 withoutReferences
    const ovRes = await request(app)
      .get(`/api/ideation/overview?clientId=${tempClientId}&month=2027-01`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.totalPlanned).toBe(30);
    expect(ovRes.body.productionReady).toBe(1);
    expect(ovRes.body.withoutReferences).toBe(0);
  }, 25000);
});
