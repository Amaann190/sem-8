import { describe, it, expect } from "vitest";
import {
  applyPinToNote,
  approvableIds,
  approvalGate,
  buildAvailableMonths,
  buildRevisionPayload,
  buildUploadPatch,
  checkStepTransition,
  chooseDefaultMonth,
  clientGridPosts,
  countPostsInMonth,
  dateKeyOf,
  dayDiff,
  filterPostsByMonth,
  formatClock,
  getStageStep,
  isAwaitingReview,
  isOverdueApproval,
  isWithinApprovalWindow,
  pinTag,
  postMonthKey,
  shiftMonth,
} from "../../artifacts/agency-os/src/components/content/pc-approval-studio/studio-logic";

const post = (over: Record<string, unknown> = {}) => ({ id: "p", ...over }) as any;

describe("studio dates and the one month rule", () => {
  it("keeps the typed day of date-only / datetime-local text and reads instants in IST", () => {
    expect(dateKeyOf("2026-11-10")).toBe("2026-11-10");
    expect(dateKeyOf("2026-11-10T23:30")).toBe("2026-11-10");
    // 20:00 UTC on 30 Jun is already 1 Jul in IST
    expect(dateKeyOf("Tue Jun 30 2026 20:00:00 GMT+0000")).toBe("2026-07-01");
    expect(dateKeyOf("not a date")).toBeNull();
    expect(dateKeyOf(null)).toBeNull();
    expect(dateKeyOf("")).toBeNull();
  });

  it("files a post under scheduled day, else shoot day, else created day", () => {
    expect(postMonthKey(post({ scheduledAt: "2026-11-30", shootDate: "2026-10-01", createdAt: "2026-01-01T00:00:00Z" }))).toBe("2026-11");
    expect(postMonthKey(post({ shootDate: "2026-10-01", createdAt: "2026-01-01T00:00:00Z" }))).toBe("2026-10");
    // created at 20:00 UTC on 30 Nov = 1 Dec 01:30 IST
    expect(postMonthKey(post({ createdAt: "2026-11-30T20:00:00.000Z" }))).toBe("2026-12");
    expect(postMonthKey(post({}))).toBeNull();
  });

  it("dropdown, filter and counts agree, so no post is invisible until 'All'", () => {
    const posts = [
      post({ id: "a", scheduledAt: "2026-12-05" }),
      post({ id: "b", createdAt: "2026-11-20T10:00:00Z" }), // unscheduled fast-track post
      post({ id: "c", shootDate: "2026-12-09" }),
    ];
    const months = buildAvailableMonths(posts);
    expect(months).toEqual(["2026-12", "2026-11"]);
    const listed = months.flatMap((m) => filterPostsByMonth(posts, m).map((p) => p.id));
    expect(listed.sort()).toEqual(["a", "b", "c"]);
    expect(months.reduce((n, m) => n + countPostsInMonth(posts, m), 0)).toBe(posts.length);
    expect(filterPostsByMonth(posts, "ALL")).toHaveLength(3);
  });

  it("defaults to the current month when it has posts, else the newest month", () => {
    expect(chooseDefaultMonth(["2026-12", "2026-11"], "2026-11")).toBe("2026-11");
    expect(chooseDefaultMonth(["2026-10", "2026-09"], "2026-12")).toBe("2026-10");
    expect(chooseDefaultMonth([], "2026-12")).toBe("2026-12");
  });

  it("shifts months across a year boundary", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-05", 0)).toBe("2026-05");
  });

  it("measures the 0-2 day approval window and overdue posts by IST day, never -0", () => {
    const today = "2026-12-16";
    expect(isWithinApprovalWindow("2026-12-16T09:00", today)).toBe(true);
    expect(isWithinApprovalWindow("2026-12-18", today)).toBe(true);
    expect(isWithinApprovalWindow("2026-12-19", today)).toBe(false);
    expect(isWithinApprovalWindow("2026-12-15", today)).toBe(false);
    expect(isWithinApprovalWindow(null, today)).toBe(false);
    expect(Object.is(dayDiff("2026-12-16", "2026-12-16"), 0)).toBe(true);
    // yesterday is overdue (a post up to 24h late used to round to -0 and slip through)
    expect(isOverdueApproval(post({ scheduledAt: "2026-12-15", status: "IN_REVIEW" }), today)).toBe(true);
    expect(isOverdueApproval(post({ scheduledAt: "2026-12-16", status: "IN_REVIEW" }), today)).toBe(false);
    expect(isOverdueApproval(post({ scheduledAt: "2026-12-01", status: "PUBLISHED" }), today)).toBe(false);
    // COMPLETED is a published post the server has verified: finished, not overdue
    expect(isOverdueApproval(post({ scheduledAt: "2026-12-01", status: "COMPLETED" }), today)).toBe(false);
    expect(isOverdueApproval(post({ scheduledAt: "garbage", status: "IDEA" }), today)).toBe(false);
  });

  it("needs-review counts posts in review, pending, or due soon without approval", () => {
    const today = "2026-12-16";
    expect(isAwaitingReview(post({ status: "IN_REVIEW" }), today)).toBe(true);
    expect(isAwaitingReview(post({ status: "PRODUCTION", internalApprovalStatus: "PENDING" }), today)).toBe(true);
    expect(isAwaitingReview(post({ status: "PRODUCTION", scheduledAt: "2026-12-17" }), today)).toBe(true);
    expect(isAwaitingReview(post({ status: "PRODUCTION", scheduledAt: "2026-12-17", internalApprovalStatus: "APPROVED" }), today)).toBe(false);
    expect(isAwaitingReview(post({ status: "PUBLISHED", scheduledAt: "2026-12-17" }), today)).toBe(false);
    expect(isAwaitingReview(post({ status: "COMPLETED", scheduledAt: "2026-12-17" }), today)).toBe(false);
  });
});

describe("approval gating (5.6-33)", () => {
  it("only In Review posts can be approved", () => {
    expect(approvalGate(post({ status: "IN_REVIEW" })).ok).toBe(true);
    for (const status of ["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION"]) {
      const gate = approvalGate(post({ status }));
      expect(gate.ok).toBe(false);
      expect(gate.reason).toMatch(/In Review/);
    }
    for (const status of ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"]) {
      const gate = approvalGate(post({ status }));
      expect(gate.ok).toBe(false);
      expect(gate.reason).toMatch(/nothing left to approve/);
    }
    expect(approvalGate(post({})).ok).toBe(false); // missing status reads as Idea
    expect(approvalGate(null).ok).toBe(false);
  });

  it("batch approval keeps only visible, approvable, known ids", () => {
    const posts = [
      post({ id: "1", status: "IN_REVIEW" }),
      post({ id: "2", status: "PUBLISHED" }),
      post({ id: "3", status: "IN_REVIEW" }),
    ];
    expect(approvableIds(posts, ["1", "2", "3", "ghost"])).toEqual(["1", "3"]);
    expect(approvableIds(posts, [])).toEqual([]);
  });
});

describe("stepper transitions (5.6-37)", () => {
  const base = { status: "PRODUCTION", approvalStatus: "PENDING", internalApprovalStatus: "PENDING", scheduledAt: "2026-12-20" };

  it("maps every status, including SCHEDULING and POSTED, to a stage", () => {
    expect(getStageStep("IDEA")).toBe(0);
    expect(getStageStep("SHOOTING")).toBe(1);
    expect(getStageStep("DESIGNING")).toBe(2);
    expect(getStageStep("IN_REVIEW")).toBe(3);
    for (const s of ["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"]) expect(getStageStep(s)).toBe(4);
  });

  it("refuses SCHEDULED without both approvals, a date and a manager", () => {
    const r1 = checkStepTransition({ post: base, targetStatus: "SCHEDULED", isManager: true });
    expect(r1.allowed).toBe(false);
    const approved = { ...base, status: "ADMIN_APPROVED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" };
    expect(checkStepTransition({ post: approved, targetStatus: "SCHEDULED", isManager: true }).allowed).toBe(true);
    expect(checkStepTransition({ post: approved, targetStatus: "SCHEDULED", isManager: false }).allowed).toBe(false);
    const noDate = checkStepTransition({ post: { ...approved, scheduledAt: null }, targetStatus: "SCHEDULED", isManager: true });
    expect(noDate.allowed).toBe(false);
    // internal approval alone (awaiting client) is not enough
    const internalOnly = { ...base, status: "IN_REVIEW", internalApprovalStatus: "APPROVED" };
    expect(checkStepTransition({ post: internalOnly, targetStatus: "SCHEDULED", isManager: true }).allowed).toBe(false);
  });

  it("never writes ADMIN_APPROVED from the stepper and locks published posts", () => {
    expect(checkStepTransition({ post: base, targetStatus: "ADMIN_APPROVED", isManager: true }).allowed).toBe(false);
    for (const status of ["PUBLISHED", "POSTED", "SCHEDULING", "COMPLETED"]) {
      expect(checkStepTransition({ post: { ...base, status }, targetStatus: "IDEA", isManager: true }).allowed).toBe(false);
    }
  });

  it("asks before moving back, lets forward moves through, ignores the current stage", () => {
    const back = checkStepTransition({ post: { ...base, status: "IN_REVIEW" }, targetStatus: "IDEA", isManager: true });
    expect(back.allowed).toBe(true);
    expect(back.allowed && back.confirm?.title).toMatch(/Move back to Idea/);
    const forward = checkStepTransition({ post: base, targetStatus: "IN_REVIEW", isManager: false });
    expect(forward).toEqual({ allowed: true });
    const same = checkStepTransition({ post: base, targetStatus: "PRODUCTION", isManager: true });
    expect(same.allowed).toBe(false);
    expect(!same.allowed && same.silent).toBe(true);
    // an approved post pulled back out of the queue warns about it
    const approvedBack = checkStepTransition({
      post: { ...base, status: "ADMIN_APPROVED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" },
      targetStatus: "IN_REVIEW",
      isManager: true,
    });
    expect(approvedBack.allowed && approvedBack.confirm?.description).toMatch(/approval and publishing queue/);
  });
});

describe("revision and pin payloads (5.6-29)", () => {
  it("omits the coordinate keys when there is no pin", () => {
    const p = buildRevisionPayload({ targetRole: "EDITOR", revisionNote: "fix", pin: null, playheadSec: 0, hasPlayer: false });
    expect(p).toEqual({ targetRole: "EDITOR", revisionNote: "fix" });
    expect("frameCoordX" in p).toBe(false);
    expect("timestampSec" in p).toBe(false);
  });

  it("keeps a pin at 0%/0s (no `||` dropping it)", () => {
    const p = buildRevisionPayload({ targetRole: "VIDEOGRAPHER", revisionNote: "x", pin: { x: 0, y: 0, timeSec: 0 }, playheadSec: 9, hasPlayer: true });
    expect(p.frameCoordX).toBe(0);
    expect(p.frameCoordY).toBe(0);
    expect(p.timestampSec).toBe(0);
  });

  it("uses the playhead only when a player exists and it has moved", () => {
    expect(buildRevisionPayload({ targetRole: "EDITOR", revisionNote: "x", pin: null, playheadSec: 12.4, hasPlayer: true }).timestampSec).toBe(12);
    expect(buildRevisionPayload({ targetRole: "EDITOR", revisionNote: "x", pin: null, playheadSec: 12.4, hasPlayer: false }).timestampSec).toBeUndefined();
    expect(buildRevisionPayload({ targetRole: "EDITOR", revisionNote: "x", pin: null, playheadSec: Number.NaN, hasPlayer: true }).timestampSec).toBeUndefined();
  });

  it("a second click moves the pin tag instead of stacking another", () => {
    const first = pinTag({ x: 10, y: 20, timeSec: 5 });
    const second = pinTag({ x: 30, y: 40, timeSec: 9 });
    let note = applyPinToNote("", null, first);
    expect(note).toBe("@00:05 [Pin at 10%, 20%]: ");
    note = applyPinToNote(note + "too dark", first, second);
    expect(note).toBe("@00:09 [Pin at 30%, 40%]: too dark");
    // when the user deleted the old tag by hand a new one is appended
    expect(applyPinToNote("my note", first, second)).toBe("my note \n@00:09 [Pin at 30%, 40%]: ");
    expect(formatClock(75.9)).toBe("01:15");
    expect(formatClock(Number.NaN)).toBe("00:00");
  });
});

describe("upload patch (5.6-30, 5.6-31)", () => {
  const carousel = { status: "APPROVED_X", mediaFiles: ["a.png", "b.png", "c.png"], assetsLink: "a.png", coverImageUrl: "a.png" };

  it("replaces one slide and keeps the others, writing mediaFiles", () => {
    const patch = buildUploadPatch({ post: carousel, url: "new.png", isImage: true, replaceSlide: 1 });
    expect(patch.mediaFiles).toEqual(["a.png", "new.png", "c.png"]);
    expect(patch.mediaUrls).toEqual(["a.png", "new.png", "c.png"]);
    expect(patch.assetsLink).toBe("a.png");
    expect("coverImageUrl" in patch).toBe(false); // slide 2 does not touch the cover
  });

  it("a cut replaces the first slide, sets an image cover, never forces a status", () => {
    const patch = buildUploadPatch({ post: { ...carousel, status: "ADMIN_APPROVED" }, url: "cut.png", isImage: true, replaceSlide: 0, keepStatus: true });
    expect(patch.mediaFiles).toEqual(["cut.png", "b.png", "c.png"]);
    expect(patch.coverImageUrl).toBe("cut.png");
    expect("status" in patch).toBe(false);
  });

  it("a video never becomes the cover; an auto-set stale cover is cleared, a custom cover is kept", () => {
    const video = buildUploadPatch({ post: { status: "PRODUCTION", mediaFiles: ["a.mp4"], assetsLink: "a.mp4", coverImageUrl: "a.mp4" }, url: "b.mp4", isImage: false });
    expect(video.coverImageUrl).toBeNull();
    expect(video.mediaFiles).toEqual(["b.mp4"]);
    const custom = buildUploadPatch({ post: { status: "PRODUCTION", mediaFiles: ["a.mp4"], assetsLink: "a.mp4", coverImageUrl: "thumb.png" }, url: "b.mp4", isImage: false });
    expect("coverImageUrl" in custom).toBe(false);
  });

  it("moves an Idea to Production on its first asset, only", () => {
    expect(buildUploadPatch({ post: { status: "IDEA" }, url: "x.mp4", isImage: false }).status).toBe("PRODUCTION");
    expect("status" in buildUploadPatch({ post: { status: "IN_REVIEW" }, url: "x.mp4", isImage: false })).toBe(false);
    expect("status" in buildUploadPatch({ post: { status: "IDEA" }, url: "x.mp4", isImage: false, keepStatus: true })).toBe(false);
  });

  it("falls back to a single-item list when the slide index is out of range", () => {
    expect(buildUploadPatch({ post: { status: "IN_REVIEW", mediaFiles: [] }, url: "x.png", isImage: true, replaceSlide: 3 }).mediaFiles).toEqual(["x.png"]);
  });
});

describe("client grid", () => {
  it("lists the active client's posts newest scheduled first, then by title", () => {
    const active = post({ id: "1", clientId: "c1" });
    const posts = [
      post({ id: "1", clientId: "c1", scheduledAt: "2026-12-01", title: "B" }),
      post({ id: "2", clientId: "c1", scheduledAt: "2026-12-05", title: "A" }),
      post({ id: "3", clientId: "c2", scheduledAt: "2026-12-09", title: "X" }),
      post({ id: "4", clientId: "c1", title: "C" }),
    ];
    expect(clientGridPosts(posts, active).map((p) => p.id)).toEqual(["2", "1", "4"]);
    expect(clientGridPosts(posts, null)).toEqual([]);
  });
});
