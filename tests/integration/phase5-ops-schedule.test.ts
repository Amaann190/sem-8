import { describe, expect, it, afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import {
  attendanceTable,
  clientsTable,
  contentPostsTable,
  leaveRequestsTable,
  shootsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import { getTestAdmin } from "../test-helper";
import { bearer, createUser } from "../security/helpers";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { calculateDailyOpsData } from "../../artifacts/api-server/src/services/dailyOpsReportService";
import {
  autoAssignMonthContentPosts,
  computeThreeDaysPrior,
} from "../../artifacts/api-server/src/services/contentAutoAssignService";

/**
 * Phase 5 operations batch, part 2: shoots PATCH (5.2-10), daily ops (5.2-9, 5.2-14), content auto-assign (5.2-11)
 * and IST business dates (5.2-12).
 */
describe("Phase 5 ops: shoots, daily ops, auto-assign, IST dates", () => {
  let admin: { id: string; token: string };
  let clientId = "";
  const shootIds: string[] = [];
  const userIds: string[] = [];
  const postIds: string[] = [];
  const taskIds: string[] = [];
  const leaveIds: string[] = [];

  /** NotificationService is a no-op under NODE_ENV=test, so record the calls instead of reading rows. */
  const notified: Array<{ userId: string; title: string }> = [];
  function notificationFor(userId: string, titlePart: string) {
    return notified.find((n) => n.userId === userId && n.title.includes(titlePart)) ?? null;
  }

  beforeAll(async () => {
    admin = await getTestAdmin();
    const [c] = await db.insert(clientsTable).values({ companyName: "Phase5 Schedule Client", status: "ACTIVE" }).returning();
    clientId = c.id;
  });

  beforeEach(() => {
    notified.length = 0;
    vi.spyOn(NotificationService, "createNotification").mockImplementation(async (p: any) => {
      notified.push({ userId: p.userId, title: p.title });
      return { id: "mock", ...p } as any;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete process.env.CONTENT_ROSTER_DESIGNER_IDS;
    delete process.env.CONTENT_ROSTER_EDITOR_IDS;
    delete process.env.CONTENT_ROSTER_SHOOT_EDITOR_IDS;
  });

  afterAll(async () => {
    if (shootIds.length) await db.delete(shootsTable).where(inArray(shootsTable.id, shootIds)).catch(() => {});
    if (leaveIds.length) await db.delete(leaveRequestsTable).where(inArray(leaveRequestsTable.id, leaveIds)).catch(() => {});
    if (userIds.length) await db.delete(attendanceTable).where(inArray(attendanceTable.userId, userIds)).catch(() => {});
    if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
    if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)).catch(() => {});
  });

  // ─── 5.2-10 shoots ─────────────────────────────────────────────────────────

  describe("shoots (5.2-10)", () => {
    it("tolerates null crew entries on create and fills in the crew names", async () => {
      const crew = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Crew One" });
      userIds.push(crew.id);
      const res = await request(app)
        .post("/api/shoots")
        .set(bearer(admin.token))
        .send({ title: "P5 shoot null crew", shootDate: "2031-05-01", crewAssignees: [null, { userId: crew.id, role: "Editor" }, ""] });
      expect(res.status).toBe(201);
      shootIds.push(res.body.id);
      expect(res.body.crewAssignees).toHaveLength(1);
      expect(res.body.crewAssignees[0]).toMatchObject({ userId: crew.id, userName: "P5 Crew One" });
    });

    it("PATCH validates status, dates, times, FKs and crew (400/404, never 500)", async () => {
      const [shoot] = await db
        .insert(shootsTable)
        .values({ title: "P5 patch target", shootDate: "2031-05-02", startTime: "10:00", endTime: "18:00" })
        .returning();
      shootIds.push(shoot.id);
      const patch = (body: object) => request(app).patch(`/api/shoots/${shoot.id}`).set(bearer(admin.token)).send(body);

      expect((await patch({ status: "FLYING" })).status).toBe(400);
      expect((await patch({ shootDate: "2031-02-31" })).status).toBe(400);
      expect((await patch({ startTime: "25:00" })).status).toBe(400);
      expect((await patch({ startTime: "17:00", endTime: "09:00" })).status).toBe(400);
      expect((await patch({ title: "   " })).status).toBe(400);
      expect((await patch({ clientId: crypto.randomUUID() })).status).toBe(404);
      expect((await patch({ projectId: crypto.randomUUID() })).status).toBe(404);
      expect((await patch({ crewAssignees: [{ userId: crypto.randomUUID(), role: "Editor" }] })).status).toBe(400);
      expect((await patch({ crewAssignees: "nope" })).status).toBe(400);
      expect((await patch({ crewAssignees: [null] })).status).toBe(200);
      const ghost = await request(app).patch(`/api/shoots/${crypto.randomUUID()}`).set(bearer(admin.token)).send({ title: "x" });
      expect(ghost.status).toBe(404);

      const ok = await patch({ title: "P5 renamed", status: "CONFIRMED", clientId });
      expect(ok.status).toBe(200);
      expect(ok.body.title).toBe("P5 renamed");
      expect(ok.body.status).toBe("CONFIRMED");
    });

    it("refuses a double-booked crew member unless allowCrewConflicts is set", async () => {
      const crew = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Busy Crew" });
      userIds.push(crew.id);
      const first = await request(app)
        .post("/api/shoots")
        .set(bearer(admin.token))
        .send({ title: "P5 first", shootDate: "2031-05-10", startTime: "10:00", endTime: "14:00", crewAssignees: [{ userId: crew.id, role: "Editor" }] });
      expect(first.status).toBe(201);
      shootIds.push(first.body.id);

      const clash = await request(app)
        .post("/api/shoots")
        .set(bearer(admin.token))
        .send({ title: "P5 clash", shootDate: "2031-05-10", startTime: "13:00", endTime: "17:00", crewAssignees: [{ userId: crew.id, role: "Editor" }] });
      expect(clash.status).toBe(409);
      expect(clash.body.error.code).toBe("CREW_CONFLICT");

      // non-overlapping hours are fine
      const later = await request(app)
        .post("/api/shoots")
        .set(bearer(admin.token))
        .send({ title: "P5 later", shootDate: "2031-05-10", startTime: "15:00", endTime: "18:00", crewAssignees: [{ userId: crew.id, role: "Editor" }] });
      expect(later.status).toBe(201);
      shootIds.push(later.body.id);

      // moving it into the first shoot's hours through PATCH is the same conflict
      const move = await request(app).patch(`/api/shoots/${later.body.id}`).set(bearer(admin.token)).send({ startTime: "12:00" });
      expect(move.status).toBe(409);
      const forced = await request(app).patch(`/api/shoots/${later.body.id}`).set(bearer(admin.token)).send({ startTime: "12:00", allowCrewConflicts: true });
      expect(forced.status).toBe(200);
    });

    it("notifies crew when they are added, when the schedule changes and when the shoot is cancelled", async () => {
      const added = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Notified Crew" });
      userIds.push(added.id);
      const [shoot] = await db.insert(shootsTable).values({ title: "P5 notify shoot", shootDate: "2031-06-01" }).returning();
      shootIds.push(shoot.id);

      const addRes = await request(app)
        .patch(`/api/shoots/${shoot.id}`)
        .set(bearer(admin.token))
        .send({ crewAssignees: [{ userId: added.id, role: "Director" }] });
      expect(addRes.status).toBe(200);
      expect(notificationFor(added.id, "Shoot Scheduled")).toBeTruthy();

      const moveRes = await request(app).patch(`/api/shoots/${shoot.id}`).set(bearer(admin.token)).send({ shootDate: "2031-06-02" });
      expect(moveRes.status).toBe(200);
      expect(notificationFor(added.id, "Shoot Updated")).toBeTruthy();

      const cancelRes = await request(app).patch(`/api/shoots/${shoot.id}`).set(bearer(admin.token)).send({ status: "CANCELLED" });
      expect(cancelRes.status).toBe(200);
      expect(notificationFor(added.id, "Shoot Cancelled")).toBeTruthy();
    });
  });

  // ─── 5.2-9 / 5.2-14 daily ops ──────────────────────────────────────────────

  describe("daily ops (5.2-9, 5.2-14)", () => {
    it("/live rejects a bad timezone or date with 400 and accepts a good one", async () => {
      const bad = await request(app).get("/api/daily-ops/live?timezone=Mars/Olympus").set(bearer(admin.token));
      expect(bad.status).toBe(400);
      const badDate = await request(app).get("/api/daily-ops/live?reportingDate=2031-02-31").set(bearer(admin.token));
      expect(badDate.status).toBe(400);
      const good = await request(app).get("/api/daily-ops/live?timezone=UTC&reportingDate=2031-03-05").set(bearer(admin.token));
      expect(good.status).toBe(200);
      const genBad = await request(app).post("/api/daily-ops/reports/generate").set(bearer(admin.token)).send({ timezone: "Nope/Zone" });
      expect(genBad.status).toBe(400);
    });

    it("maps shoot crew objects to users and reports ON_LEAVE apart from absent", async () => {
      const date = "2031-03-05";
      const onShoot = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 On Shoot Person" });
      const leaveRow = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Leave Row Person" });
      const leaveReq = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Leave Request Person" });
      const absent = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Absent Person" });
      userIds.push(onShoot.id, leaveRow.id, leaveReq.id, absent.id);

      const [shoot] = await db
        .insert(shootsTable)
        .values({
          title: "P5 ops shoot",
          shootDate: date,
          status: "CONFIRMED",
          crewAssignees: [{ userId: onShoot.id, userName: "P5 On Shoot Person", role: "Editor" }],
        })
        .returning();
      shootIds.push(shoot.id);
      await db.insert(attendanceTable).values({ userId: leaveRow.id, date, status: "ON_LEAVE" });
      const [lv] = await db
        .insert(leaveRequestsTable)
        .values({ userId: leaveReq.id, type: "CASUAL", startDate: "2031-03-04", endDate: "2031-03-06", status: "APPROVED" })
        .returning();
      leaveIds.push(lv.id);

      const data = await calculateDailyOpsData({ reportingDate: date, timezone: "Asia/Kolkata" });
      const snap = data.attendanceSnapshot;
      expect(snap.onShoot).toContain("P5 On Shoot Person");
      expect(snap.onLeave).toEqual(expect.arrayContaining(["P5 Leave Row Person", "P5 Leave Request Person"]));
      expect(snap.absent).toContain("P5 Absent Person");
      expect(snap.absent).not.toContain("P5 Leave Row Person");
      expect(snap.absent).not.toContain("P5 Leave Request Person");
      expect(snap.absent).not.toContain("P5 On Shoot Person");
      expect(data.consolidatedText).toMatch(/On leave:/);
    });
  });

  // ─── 5.2-11 content auto-assign ────────────────────────────────────────────

  describe("content auto-assign (5.2-11)", () => {
    it("uses the configured roster, reads crew.userId, balances load and assigns inside one run", async () => {
      const designer = await createUser({ systemRole: "DESIGNER", role: "Designer", name: "P5 Zoe (not designer 1)" });
      const editor = await createUser({ systemRole: "EDITOR", role: "Editor", name: "P5 Ed Plain" });
      const shootEditor = await createUser({ systemRole: "EDITOR", role: "Shoot Editor", name: "P5 Ed Shoot" });
      userIds.push(designer.id, editor.id, shootEditor.id);
      process.env.CONTENT_ROSTER_DESIGNER_IDS = designer.id;
      process.env.CONTENT_ROSTER_EDITOR_IDS = `${editor.id},${shootEditor.id}`;
      process.env.CONTENT_ROSTER_SHOOT_EDITOR_IDS = shootEditor.id;

      const month = "2031-04";
      // the plain editor already carries 3 reels, so on load alone the shoot editor (2 base penalty + 0) would win
      for (let i = 0; i < 3; i++) {
        const [p] = await db
          .insert(contentPostsTable)
          .values({ title: `R${i + 10} existing`, clientId, contentType: "REEL", scheduledAt: `${month}-2${i}`, assigneeId: editor.id, status: "SCRIPTING" })
          .returning();
        postIds.push(p.id);
      }
      // ... but the shoot editor is on a crew (object shape) inside the reel's window, so they are skipped
      const [shoot] = await db
        .insert(shootsTable)
        .values({ title: "P5 editor shoot", shootDate: "2031-04-08", status: "CONFIRMED", crewAssignees: [{ userId: shootEditor.id, role: "Editor" }] })
        .returning();
      shootIds.push(shoot.id);

      const [reel] = await db
        .insert(contentPostsTable)
        .values({ title: "R1 launch reel", clientId, contentType: "REEL", scheduledAt: `${month}-10`, status: "IDEA" })
        .returning();
      const [still] = await db
        .insert(contentPostsTable)
        .values({ title: "Static offer", clientId, contentType: "POST", scheduledAt: `${month}-12`, status: "IDEA" })
        .returning();
      const [reelOnDesigner] = await db
        .insert(contentPostsTable)
        .values({ title: "R2 misfiled reel", clientId, contentType: "REEL", scheduledAt: `${month}-14`, status: "IDEA", assigneeId: designer.id })
        .returning();
      postIds.push(reel.id, still.id, reelOnDesigner.id);

      const result = await autoAssignMonthContentPosts({ month, clientId, actorId: admin.id });
      expect(result.assignedCount).toBe(3);
      const byPost = new Map(result.assignments.map((a) => [a.postId, a]));
      expect(byPost.get(reel.id)?.assigneeId).toBe(editor.id);
      // 14 Apr is outside the shoot editor's shoot window and the plain editor is now at 4 reels: the misfiled reel
      // moves off the designer to the shoot editor.
      expect(byPost.get(reelOnDesigner.id)?.assigneeId).toBe(shootEditor.id);
      expect(byPost.get(still.id)?.assigneeId).toBe(designer.id);
      expect(byPost.get(still.id)?.type).toBe("GRAPHIC");

      const [reelAfter] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, reel.id));
      expect(reelAfter.linkedTaskId).toBeTruthy();
      taskIds.push(reelAfter.linkedTaskId!);
      const [stillAfter] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, still.id));
      taskIds.push(stillAfter.linkedTaskId!);
      const [misfiled] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, reelOnDesigner.id));
      taskIds.push(misfiled.linkedTaskId!);
      const [task] = await db.select().from(tasksTable).where(eq(tasksTable.id, reelAfter.linkedTaskId!));
      expect(task.assigneeId).toBe(editor.id);
      expect(task.title).toContain("Phase5 Schedule Client");

      // a second run finds nothing left to assign
      const again = await autoAssignMonthContentPosts({ month, clientId, actorId: admin.id });
      expect(again.assignedCount).toBe(0);
    });

    it("hard-coded names no longer pick anybody: with no roster nothing is assigned", async () => {
      const decoy = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "designer 1" });
      userIds.push(decoy.id);
      process.env.CONTENT_ROSTER_DESIGNER_IDS = crypto.randomUUID();
      process.env.CONTENT_ROSTER_EDITOR_IDS = crypto.randomUUID();
      const [post] = await db
        .insert(contentPostsTable)
        .values({ title: "Orphan static", clientId, contentType: "POST", scheduledAt: "2031-07-10", status: "IDEA" })
        .returning();
      postIds.push(post.id);
      const result = await autoAssignMonthContentPosts({ month: "2031-07", clientId });
      expect(result.assignedCount).toBe(0);
      const [after] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, post.id));
      expect(after.assigneeId).toBeNull();
    });
  });

  // ─── 5.2-12 IST dates ──────────────────────────────────────────────────────

  describe("IST business dates (5.2-12)", () => {
    // 20:00 UTC on 16 Dec is 01:30 IST on 17 Dec: the UTC date is still "yesterday".
    const lateUtc = new Date("2026-12-16T20:00:00Z");

    it("computeThreeDaysPrior never returns a date before IST today", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(lateUtc);
      expect(computeThreeDaysPrior("2026-12-18")).toBe("2026-12-17");
      expect(computeThreeDaysPrior("2027-01-10")).toBe("2027-01-07");
      expect(computeThreeDaysPrior("not a date")).toBe("2026-12-17");
    });

    it("workload summary counts a task due earlier on the IST today as overdue", async () => {
      const emp = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Workload Person" });
      userIds.push(emp.id);
      const [task] = await db
        .insert(tasksTable)
        // 15:30 IST on 16 Dec
        .values({ title: "P5 due on the 16th", assigneeId: emp.id, status: "TODO", dueDate: new Date("2026-12-16T10:00:00Z") })
        .returning();
      taskIds.push(task.id);

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(lateUtc);
      const token = signToken(admin.id);
      const res = await request(app).get("/api/workload/summary").set(bearer(token));
      expect(res.status).toBe(200);
      const row = (res.body.employees as any[]).find((e) => e.userId === emp.id);
      expect(row.overdueTasks).toBe(1);
    });

    it("delivery truth overdue-task KPI uses the IST day", async () => {
      const emp = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "P5 Delivery Person" });
      userIds.push(emp.id);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(lateUtc);
      const token = signToken(admin.id);
      const before = await request(app).get("/api/delivery-truth/dashboard").set(bearer(token));
      expect(before.status).toBe(200);

      const [task] = await db
        .insert(tasksTable)
        .values({ title: "P5 delivery overdue", assigneeId: emp.id, status: "TODO", dueDate: new Date("2026-12-16T10:00:00Z") })
        .returning();
      taskIds.push(task.id);
      const after = await request(app).get("/api/delivery-truth/dashboard").set(bearer(token));
      expect(after.body.kpis.overdueTasks).toBe(before.body.kpis.overdueTasks + 1);
    });

    it("performance default month and AI ops use the IST month", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-30T20:00:00Z")); // 1 Dec 01:30 IST
      const token = signToken(admin.id);
      const res = await request(app).get("/api/performance/monthly").set(bearer(token));
      expect(res.status).toBe(200);
      expect(res.body.month).toBe("2026-12");
    });
  });
});
