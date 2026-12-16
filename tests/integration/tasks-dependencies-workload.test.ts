import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import { tasksTable, taskDependenciesTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";

describe("Phase 5: Task Dependencies, Circular Detection, Override & Workload", () => {
  const taskIds: string[] = [];

  afterAll(async () => {
    for (const id of taskIds) {
      await db.delete(taskDependenciesTable).where(eq(taskDependenciesTable.taskId, id)).catch(() => {});
      await db.delete(tasksTable).where(eq(tasksTable.id, id)).catch(() => {});
    }
  });

  it("blocks circular dependencies, blocks completing dependent tasks before predecessors, and allows manager override with reason", async () => {
    const admin = await getTestAdmin();

    const [t1] = await db.insert(tasksTable).values({ title: "Predecessor: Edit Reel 01", status: "IN_PROGRESS", approvalStatus: "APPROVED" }).returning();
    const [t2] = await db.insert(tasksTable).values({ title: "Dependent: Upload & Publish Reel 01", status: "TODO", approvalStatus: "APPROVED" }).returning();
    taskIds.push(t1.id, t2.id);

    // 1. Add dependency: t2 depends on t1
    const depRes = await request(app)
      .post(`/api/tasks/${t2.id}/dependencies`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ dependsOnTaskId: t1.id });
    expect(depRes.status).toBe(201);
    const depId = depRes.body.id;

    // 2. Circular dependency t1 -> t2 is rejected with 400
    const circRes = await request(app)
      .post(`/api/tasks/${t1.id}/dependencies`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ dependsOnTaskId: t2.id });
    expect(circRes.status).toBe(400);
    expect(circRes.body.error.message).toMatch(/circular/i);

    // 3. Completing t2 while t1 is IN_PROGRESS is blocked with 400
    const blockedDone = await request(app)
      .patch(`/api/tasks/${t2.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ status: "DONE" });
    expect(blockedDone.status).toBe(400);
    expect(blockedDone.body.error.message).toMatch(/predecessor/i);

    // 4. Manager overrides dependency with recorded reason
    const overrideRes = await request(app)
      .post(`/api/tasks/${t2.id}/dependencies/${depId}/override`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Approved rush upload using client-supplied cut" });
    expect(overrideRes.status).toBe(200);
    expect(overrideRes.body.overrideReason).toBe("Approved rush upload using client-supplied cut");

    // 5. Completing t2 now succeeds
    const doneRes = await request(app)
      .patch(`/api/tasks/${t2.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ status: "DONE" });
    expect(doneRes.status).toBe(200);
    expect(doneRes.body.status).toBe("DONE");

    // 6. Workload summary returns capacity metrics
    const wlRes = await request(app)
      .get("/api/workload/summary")
      .set("Authorization", `Bearer ${admin.token}`);
    expect(wlRes.status).toBe(200);
    expect(Array.isArray(wlRes.body.employees)).toBe(true);
  }, 25000);
});
