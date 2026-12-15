import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import { clientsTable, contentPostsTable, monthlyDeliverySnapshotsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";

describe("Phase 4: Delivery Truth Dashboard, Attention Required & Immutable Snapshots", () => {
  let tempClientId = "";
  const tempPostIds: string[] = [];
  let tempSnapshotId = "";

  afterAll(async () => {
    if (tempSnapshotId) await db.delete(monthlyDeliverySnapshotsTable).where(eq(monthlyDeliverySnapshotsTable.id, tempSnapshotId)).catch(() => {});
    for (const id of tempPostIds) {
      await db.delete(contentPostsTable).where(eq(contentPostsTable.id, id)).catch(() => {});
    }
    if (tempClientId) await db.delete(clientsTable).where(eq(clientsTable.id, tempClientId)).catch(() => {});
  });

  it("distinguishes approved vs uploaded vs published, excludes cancelled work, and freezes immutable snapshots", async () => {
    const admin = await getTestAdmin();
    const month = "2027-02";

    const [client] = await db
      .insert(clientsTable)
      .values({ companyName: "Truth Client", status: "ACTIVE" })
      .returning();
    tempClientId = client.id;

    // 1. Approved but not uploaded
    const [pApproved] = await db.insert(contentPostsTable).values({
      title: "Reel Awaiting Upload",
      clientId: tempClientId,
      scheduledAt: `${month}-10`,
      status: "APPROVED",
      approvalStatus: "APPROVED",
      internalApprovalStatus: "APPROVED",
      finalUploadStatus: "PENDING",
      publishingStatus: "NOT_ASSIGNED",
      verificationStatus: "UNVERIFIED",
    }).returning();
    tempPostIds.push(pApproved.id);

    // 2. Cancelled post (must NOT count as approved or delivered)
    const [pCancelled] = await db.insert(contentPostsTable).values({
      title: "Cancelled Post",
      clientId: tempClientId,
      scheduledAt: `${month}-12`,
      status: "CANCELLED",
      approvalStatus: "APPROVED",
      internalApprovalStatus: "APPROVED",
      publishingStatus: "PUBLISHED",
      verificationStatus: "SYSTEM_VERIFIED",
    }).returning();
    tempPostIds.push(pCancelled.id);

    const dashRes = await request(app)
      .get(`/api/delivery-truth/dashboard?month=${month}&clientId=${tempClientId}`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(dashRes.status).toBe(200);
    expect(dashRes.body.kpis.approvedAwaitingUpload).toBe(1);
    expect(dashRes.body.kpis.publishedAndVerified).toBe(0);
    expect(dashRes.body.alerts.some((a: any) => a.category === "APPROVED_AWAITING_UPLOAD" && a.entityId === pApproved.id)).toBe(true);

    // 3. Freeze monthly snapshot
    const snapRes = await request(app)
      .post("/api/delivery-truth/snapshots")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ month, clientId: tempClientId });
    expect(snapRes.status).toBe(201);
    tempSnapshotId = snapRes.body.id;

    // 4. Modify underlying post AFTER snapshot -> snapshot remains immutable!
    await db
      .update(contentPostsTable)
      .set({ finalUploadStatus: "UPLOADED", publishingStatus: "PUBLISHED", verificationStatus: "SYSTEM_VERIFIED" })
      .where(eq(contentPostsTable.id, pApproved.id));

    const snapListRes = await request(app)
      .get(`/api/delivery-truth/snapshots?month=${month}&clientId=${tempClientId}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(snapListRes.status).toBe(200);
    const frozen = snapListRes.body.find((s: any) => s.id === tempSnapshotId);
    expect(frozen.snapshotJson.kpis.approvedAwaitingUpload).toBe(1);
    expect(frozen.snapshotJson.kpis.publishedAndVerified).toBe(0);
  }, 60000);
});
