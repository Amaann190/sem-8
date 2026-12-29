import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import { clientsTable, contentPostsTable, creativeVersionsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";

describe("Phase 3: Content Lifecycle, Versioning Invalidation & Publication Evidence", () => {
  let tempClientId = "";
  let tempPostId = "";

  afterAll(async () => {
    if (tempPostId) {
      await db.delete(creativeVersionsTable).where(eq(creativeVersionsTable.contentPostId, tempPostId)).catch(() => {});
      await db.delete(contentPostsTable).where(eq(contentPostsTable.id, tempPostId)).catch(() => {});
    }
    if (tempClientId) {
      await db.delete(clientsTable).where(eq(clientsTable.id, tempClientId)).catch(() => {});
    }
  });

  it("enforces approval invalidation on re-upload, blocks publishing without upload/evidence, and separates reported vs verified publication", async () => {
    const admin = await getTestAdmin();

    const [client] = await db
      .insert(clientsTable)
      .values({ companyName: "Lifecycle Test Client", status: "ACTIVE" })
      .returning();
    tempClientId = client.id;

    // 1. Create a content post that is approved
    const [post] = await db
      .insert(contentPostsTable)
      .values({
        title: "January Reel 04",
        clientId: tempClientId,
        platform: "INSTAGRAM",
        contentType: "REEL",
        status: "ADMIN_APPROVED",
        approvalStatus: "APPROVED",
        internalApprovalStatus: "APPROVED",
        finalUploadStatus: "PENDING",
        publishingStatus: "NOT_ASSIGNED",
        verificationStatus: "UNVERIFIED",
      })
      .returning();
    tempPostId = post.id;

    // 2. Approved content without final upload cannot be published (400)
    const noUploadPub = await request(app)
      .post(`/api/content-posts/${tempPostId}/publish`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        publishedPlatform: "INSTAGRAM",
        publishedAccount: "@client",
        publishedUrl: "https://instagram.com/reel/abc",
        publicationProofUrl: "https://cdn.example.com/proof.png",
      });
    expect(noUploadPub.status).toBe(400);
    expect(noUploadPub.body.error.message).toMatch(/final asset/i);

    // 3. Uploading a new creative version invalidates previous approval
    const verRes = await request(app)
      .post(`/api/content-posts/${tempPostId}/versions`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        fileUrl: "https://cdn.example.com/reel_v2.mp4",
        fileName: "reel_v2.mp4",
        stage: "REVISED",
        note: "Updated CTA text",
      });
    expect(verRes.status).toBe(201);
    expect(verRes.body.approvalInvalidated).toBe(true);
    expect(verRes.body.post.internalApprovalStatus).toBe("PENDING");
    expect(verRes.body.post.approvalStatus).toBe("PENDING");

    expect(verRes.body.post.status).toBe("IN_REVIEW");

    // 4. The new version needs approval again; then the final asset upload succeeds without publishing the post
    const upload = () => request(app)
      .post(`/api/content-posts/${tempPostId}/final-upload`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        finalFileName: "January_Reel_04_Final.mp4",
        finalFileType: "MP4",
        finalFileVersion: "V2",
        finalStorageLocation: "https://cdn.example.com/reel_v2.mp4",
      });
    expect((await upload()).status).toBe(409);
    const approveRes = await request(app).post(`/api/content-posts/${tempPostId}/approve`).set("Authorization", `Bearer ${admin.token}`);
    expect(approveRes.status).toBe(200);
    const uploadRes = await upload();
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.finalUploadStatus).toBe("UPLOADED");
    expect(uploadRes.body.publishingStatus).not.toBe("PUBLISHED");

    // 5. Publishing without live URL / proof is rejected (400)
    const missingProofPub = await request(app)
      .post(`/api/content-posts/${tempPostId}/publish`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        publishedPlatform: "INSTAGRAM",
        publishedAccount: "@client",
      });
    expect(missingProofPub.status).toBe(400);

    // 6. Publishing with full evidence sets EMPLOYEE_REPORTED (not SYSTEM_VERIFIED)
    const pubRes = await request(app)
      .post(`/api/content-posts/${tempPostId}/publish`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        publishedPlatform: "INSTAGRAM",
        publishedAccount: "@client",
        publishedUrl: "https://instagram.com/reel/final123",
        publicationProofUrl: "https://cdn.example.com/proof_final.png",
      });
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.publishingStatus).toBe("PUBLISHED");
    expect(pubRes.body.verificationStatus).toBe("EMPLOYEE_REPORTED");

    // 7. Explicit verification sets SYSTEM_VERIFIED and COMPLETED
    const verifyRes = await request(app)
      .post(`/api/content-posts/${tempPostId}/verify-publication`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.verificationStatus).toBe("SYSTEM_VERIFIED");
    expect(verifyRes.body.status).toBe("COMPLETED");
  }, 25000);
});
