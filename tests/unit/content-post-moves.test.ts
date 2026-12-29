// The screens must not offer a content move the server refuses: the web rules are compared with the server's table.
import { describe, expect, it } from "vitest";
import * as web from "../../artifacts/agency-os/src/components/content/post-moves";
import { changedPayload, draftFromPost } from "../../artifacts/agency-os/src/components/content/post-draft";
import { checkStepTransition } from "../../artifacts/agency-os/src/components/content/pc-approval-studio/studio-logic";
import {
  CONTENT_STATUS_TRANSITIONS,
  assertContentStatusChange,
  assertFinalUpload,
  assertHandoff,
  assertPublishable,
  assertStartStatus,
  taskStatusForPost,
} from "../../artifacts/api-server/src/lib/contentStages";
import { creativeMayChange, withdrawApproval } from "../../artifacts/api-server/src/lib/contentMoves";

const STATUSES = Object.keys(CONTENT_STATUS_TRANSITIONS);
const APPROVED = { approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" };
const accepts = (check: () => void) => {
  try {
    check();
    return true;
  } catch {
    return false;
  }
};
// Every value the two approval columns can hold, together with every status and with or without a date.
const variants = [null, "PENDING", "APPROVED", "REJECTED", "NEEDS_CHANGES"].flatMap((approvalStatus) =>
  [null, "PENDING", "APPROVED", "REJECTED", "CHANGES_REQUESTED"].map((internalApprovalStatus) => ({ approvalStatus, internalApprovalStatus })),
);
/** The one thing `withdrawApproval` does to other tables, left out. */
const noDb: any = { update: () => ({ set: () => ({ where: async () => {} }) }) };

describe("content post moves", () => {
  describe.each(STATUSES)("from %s", (status) => {
    it.each(variants)("offers exactly what the server accepts (manager $internalApprovalStatus, client $approvalStatus)", async (approvals) => {
      for (const scheduledAt of ["2099-01-01", null]) {
        const post = { status, scheduledAt, ...approvals };
        const server = STATUSES.filter((to) => to === status || accepts(() => assertContentStatusChange(status, to, post)));
        expect([...web.statusChoices(post)].sort()).toEqual(server.sort());
        // The studio's stepper leaves a post that is being scheduled to the form.
        if (status !== "SCHEDULED" && status !== "SCHEDULING") {
          expect(checkStepTransition({ post, targetStatus: "SCHEDULED", isManager: true }).allowed).toBe(server.includes("SCHEDULED"));
        }
        const publishable = accepts(() => assertPublishable(post));
        expect(web.publishGate(post).ok).toBe(publishable);
        // POST /publish: a live post may correct its evidence, any other needs the approvals and the final file.
        const live = status === "PUBLISHED" || status === "POSTED";
        for (const finalUploadStatus of ["UPLOADED", "PENDING", null]) {
          expect(web.evidenceGate({ ...post, finalUploadStatus }).ok).toBe(live || (publishable && finalUploadStatus === "UPLOADED"));
        }
        expect(web.finalUploadGate(post).ok).toBe(accepts(() => assertFinalUpload(status)));
        expect(web.creativeGate(post).ok).toBe(creativeMayChange(post));
        expect(web.revisionGate(post).ok).toBe(accepts(() => assertHandoff("ROUTE_REVISION", status)));
        for (const clientApprovalStatus of [null, "APPROVED"]) {
          const changes = await withdrawApproval(noDb, { id: "p", ...post, clientApprovalStatus } as any, "changed");
          expect(web.editWithdrawsApproval({ ...post, clientApprovalStatus })).toBe(changes.status === "IN_REVIEW");
        }
      }
    });
  });

  it("starts a new post only in a production stage", () => {
    expect(web.statusChoices(null).sort()).toEqual(STATUSES.filter((s) => accepts(() => assertStartStatus(s))).sort());
  });

  it("publishes only approved posts, and says why not", () => {
    expect(web.publishGate({ status: "IN_REVIEW", ...APPROVED }).reason).toMatch(/once it is approved/);
    expect(web.publishGate({ status: "SCHEDULED", approvalStatus: "PENDING", internalApprovalStatus: "APPROVED" }).reason).toMatch(/Approve the post/);
    // An old post marked approved without the client's approval on record.
    expect(web.publishGate({ status: "ADMIN_APPROVED", approvalStatus: "PENDING", internalApprovalStatus: "APPROVED" }).ok).toBe(false);
    expect(web.evidenceGate({ status: "SCHEDULED", ...APPROVED }).reason).toMatch(/final asset/);
    expect(web.evidenceGate({ status: "PUBLISHED" }).ok).toBe(true);
    expect(web.evidenceGate({ status: "COMPLETED" }).ok).toBe(false);
  });

  it("maps every stage to the status of the linked task", () => {
    expect(STATUSES.map((s) => [s, taskStatusForPost(s)])).toEqual([
      ["IDEA", "TODO"], ["SCRIPTING", "IN_PROGRESS"], ["SHOOTING", "IN_PROGRESS"], ["DESIGNING", "IN_PROGRESS"], ["PRODUCTION", "IN_PROGRESS"],
      ["IN_REVIEW", "IN_REVIEW"], ["ADMIN_APPROVED", "COMPLETED"], ["SCHEDULED", "COMPLETED"], ["SCHEDULING", "COMPLETED"],
      ["PUBLISHED", "COMPLETED"], ["POSTED", "COMPLETED"], ["COMPLETED", "COMPLETED"], ["CANCELLED", null],
    ]);
  });

  it("sends the opened version with a change, and nothing for an untouched form", () => {
    const opened = draftFromPost({ id: "p", title: "Reel", status: "IDEA", version: 7 });
    expect(changedPayload(opened, opened)).toEqual({});
    expect(changedPayload(opened, { ...opened, title: "New" })).toEqual({ title: "New", version: 7 });
  });
});
