// Phase 5 (5.2-5, 5.2-6, 5.2-28): work report state machine, auto-fill, fail-closed hydration, pagination,
// batched notifications, audited delete.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { eq, and } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  usersTable,
  tasksTable,
  timeEntriesTable,
  workReportsTable,
  workReportAuditLogsTable,
  notificationsTable,
  auditLogsTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";
import { todayIST } from "../../artifacts/api-server/src/lib/ist";
import { ACTION_FROM } from "../../artifacts/api-server/src/routes/workReports";
import { canReviewReport } from "../../artifacts/agency-os/src/components/reports/report-status";
import { createUser, bearer, API_ORIGIN_HEADERS, type SeededUser } from "../security/helpers";

const api = (token: string) => ({
  get: (url: string) => request(app).get(url).set(bearer(token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(token)).set(API_ORIGIN_HEADERS).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set(bearer(token)).set(API_ORIGIN_HEADERS).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(token)).set(API_ORIGIN_HEADERS),
});

describe("Phase 5: work reports", () => {
  let root: ReturnType<typeof api>;
  let rootId: string;
  let emp: SeededUser;
  let empApi: ReturnType<typeof api>;
  let manager: SeededUser;
  let managerApi: ReturnType<typeof api>;
  const reportIds: string[] = [];

  async function newReport(as: ReturnType<typeof api> = empApi, body: any = {}): Promise<string> {
    const res = await as.post("/api/work-reports", { title: `P5 report ${Math.random()}`, ...body });
    expect(res.status).toBe(201);
    reportIds.push(res.body.id);
    return res.body.id;
  }
  async function submitted(as: ReturnType<typeof api> = empApi): Promise<string> {
    const id = await newReport(as);
    const res = await as.post(`/api/work-reports/${id}/submit`);
    expect(res.status).toBe(200);
    return id;
  }

  beforeAll(async () => {
    const admin = await getTestAdmin();
    rootId = admin.id;
    root = api(admin.token);
    emp = await createUser({ systemRole: "EDITOR", name: "P5 Employee" });
    empApi = api(emp.token);
    manager = await createUser({ systemRole: "MANAGER", name: "P5 Manager" });
    managerApi = api(manager.token);
  });

  afterAll(async () => {
    for (const id of reportIds) await db.delete(workReportsTable).where(eq(workReportsTable.id, id));
  });

  describe("state machine (5.2-5)", () => {
    it("refuses approve / request-changes / review-status / archive / restore on a Draft with 409 INVALID_TRANSITION", async () => {
      const id = await newReport();
      for (const [path, body] of [
        ["approve", {}],
        ["request-changes", { managerFeedback: "x" }],
        ["review-status", {}],
        ["archive", {}],
        ["restore", {}],
      ] as const) {
        const who = path === "archive" || path === "restore" ? empApi : root;
        const res = await who.post(`/api/work-reports/${id}/${path}`, body);
        expect(res.status, path).toBe(409);
        expect(res.body.error.code, path).toBe("INVALID_TRANSITION");
      }
    });

    it("submit works once; a second submit, or submitting an Approved report, is a 409", async () => {
      const id = await submitted();
      const again = await empApi.post(`/api/work-reports/${id}/submit`);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe("INVALID_TRANSITION");

      expect((await managerApi.post(`/api/work-reports/${id}/approve`)).status).toBe(200);
      const afterApprove = await empApi.post(`/api/work-reports/${id}/submit`);
      expect(afterApprove.status).toBe(409);
    });

    it("full happy path: submit -> under review -> request changes -> resubmit -> approve", async () => {
      const id = await submitted();
      expect((await managerApi.post(`/api/work-reports/${id}/review-status`)).body.status).toBe("Under Review");
      expect((await managerApi.post(`/api/work-reports/${id}/request-changes`, { managerFeedback: "more" })).body.status).toBe("Needs Changes");
      const re = await empApi.post(`/api/work-reports/${id}/submit`);
      expect(re.body.status).toBe("Resubmitted");
      // Needs Changes cannot be approved directly, Resubmitted can.
      const approved = await managerApi.post(`/api/work-reports/${id}/approve`);
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("Approved");
      expect(approved.body.approvedAt).toBeTruthy();
    });

    it("a report in Needs Changes cannot be approved (409)", async () => {
      const id = await submitted();
      await managerApi.post(`/api/work-reports/${id}/request-changes`, { managerFeedback: "fix" });
      const res = await managerApi.post(`/api/work-reports/${id}/approve`);
      expect(res.status).toBe(409);
    });

    it("blocks self-approval and self request-changes (403) but another manager can approve", async () => {
      const id = await submitted(managerApi);
      const self = await managerApi.post(`/api/work-reports/${id}/approve`);
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe("SELF_APPROVAL_FORBIDDEN");
      expect((await managerApi.post(`/api/work-reports/${id}/request-changes`, { managerFeedback: "x" })).status).toBe(403);
      const other = await root.post(`/api/work-reports/${id}/approve`);
      expect(other.status).toBe(200);
    });

    it("approve / request-changes need reports.approve: an employee, and a reports-module employee, get 403", async () => {
      const id = await submitted();
      expect((await empApi.post(`/api/work-reports/${id}/approve`)).status).toBe(403);
      const modUser = await createUser({ systemRole: "EDITOR", allowedModules: ["reports"], name: "P5 Reports Module" });
      const modApi = api(modUser.token);
      expect((await modApi.post(`/api/work-reports/${id}/approve`)).status).toBe(403);
      expect((await modApi.post(`/api/work-reports/${id}/request-changes`, {})).status).toBe(403);
      // still Submitted
      const row = (await root.get(`/api/work-reports/${id}`)).body;
      expect(row.status).toBe("Submitted");
    });

    it("archive only from Approved; restore returns to Approved and the employee still cannot edit", async () => {
      const id = await submitted();
      expect((await empApi.post(`/api/work-reports/${id}/archive`)).status).toBe(409);
      await managerApi.post(`/api/work-reports/${id}/approve`);

      const archived = await empApi.post(`/api/work-reports/${id}/archive`);
      expect(archived.status).toBe(200);
      expect(archived.body.status).toBe("Archived");
      // archived: restore only (a second archive is refused)
      expect((await empApi.post(`/api/work-reports/${id}/archive`)).status).toBe(409);

      const restored = await empApi.post(`/api/work-reports/${id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.status).toBe("Approved");
      const edit = await empApi.put(`/api/work-reports/${id}`, { title: "sneaky edit" });
      expect(edit.status).toBe(403);
    });

    it("restoring a legacy archived report (no recorded previous status) never makes a submitted report editable", async () => {
      const [row] = await db.insert(workReportsTable).values({
        userId: emp.id,
        title: "Legacy archived",
        status: "Archived",
        submittedAt: new Date(),
        currentVersion: 1,
      }).returning();
      reportIds.push(row.id);
      const restored = await empApi.post(`/api/work-reports/${row.id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.status).toBe("Submitted");
      expect((await empApi.put(`/api/work-reports/${row.id}`, { title: "edit" })).status).toBe(403);
    });

    it("restore on a non-archived report is a 409", async () => {
      const id = await submitted();
      expect((await empApi.post(`/api/work-reports/${id}/restore`)).status).toBe(409);
    });

    it("review-reopen validates the action and needs a pending request on an Approved report", async () => {
      const id = await submitted();
      // not approved yet
      expect((await root.post(`/api/work-reports/${id}/review-reopen`, { action: "approve" })).status).toBe(409);
      await managerApi.post(`/api/work-reports/${id}/approve`);
      expect((await root.post(`/api/work-reports/${id}/review-reopen`, { action: "maybe" })).status).toBe(400);
      // approved but nothing pending
      const none = await root.post(`/api/work-reports/${id}/review-reopen`, { action: "reject" });
      expect(none.status).toBe(409);
      expect(none.body.error.code).toBe("NO_PENDING_REOPEN");

      expect((await empApi.post(`/api/work-reports/${id}/request-reopen`, { reason: "typo" })).status).toBe(200);
      // a second request while one is pending
      expect((await empApi.post(`/api/work-reports/${id}/request-reopen`, { reason: "again" })).status).toBe(409);
      const rejected = await root.post(`/api/work-reports/${id}/review-reopen`, { action: "reject", reviewComment: "no" });
      expect(rejected.status).toBe(200);
      expect(rejected.body.status).toBe("Approved");
      expect(rejected.body.reopenStatus).toBe("Rejected");
    });

    it("the reviewer of a reopen request cannot be the report owner", async () => {
      const id = await submitted(managerApi);
      await root.post(`/api/work-reports/${id}/approve`);
      await managerApi.post(`/api/work-reports/${id}/request-reopen`, { reason: "oops" });
      const res = await managerApi.post(`/api/work-reports/${id}/review-reopen`, { action: "approve" });
      expect(res.status).toBe(403);
    });
  });

  describe("auto-fill (5.2-6)", () => {
    let projectlessTaskIds: string[] = [];
    let timeIds: string[] = [];

    beforeAll(async () => {
      const now = new Date();
      const [done] = await db.insert(tasksTable).values({ title: "P5 done task", status: "DONE", assigneeId: emp.id, updatedAt: now } as any).returning();
      const [open] = await db.insert(tasksTable).values({ title: "P5 open task", status: "IN_PROGRESS", priority: "HIGH", assigneeId: emp.id } as any).returning();
      const [co] = await db.insert(tasksTable).values({ title: "P5 co task", status: "TODO", coAssignees: [emp.id] } as any).returning();
      const [other] = await db.insert(tasksTable).values({ title: "P5 someone else's", status: "TODO", assigneeId: rootId } as any).returning();
      const [deleted] = await db.insert(tasksTable).values({ title: "P5 deleted task", status: "TODO", assigneeId: emp.id, deletedAt: now } as any).returning();
      projectlessTaskIds = [done.id, open.id, co.id, other.id, deleted.id];
      const t1 = await db.insert(timeEntriesTable).values({ userId: emp.id, startedAt: now, endedAt: now, durationMin: 90, note: "P5 design work" } as any).returning();
      const t2 = await db.insert(timeEntriesTable).values({ userId: emp.id, startedAt: now, endedAt: now, durationMin: 30 } as any).returning();
      const t3 = await db.insert(timeEntriesTable).values({ userId: emp.id, startedAt: now, endedAt: now, durationMin: 600, deletedAt: now } as any).returning();
      timeIds = [t1[0].id, t2[0].id, t3[0].id];
    });

    afterAll(async () => {
      for (const id of timeIds) await db.delete(timeEntriesTable).where(eq(timeEntriesTable.id, id));
      for (const id of projectlessTaskIds) await db.delete(tasksTable).where(eq(tasksTable.id, id));
    });

    it("returns real hours (from duration_min), real counts and the shape the web app reads", async () => {
      const today = todayIST();
      const res = await empApi.get(`/api/work-reports/auto-fill?startDate=${today}&endDate=${today}`);
      expect(res.status).toBe(200);
      expect(res.body.totalHours).toBe(2); // 90 + 30 minutes, the soft-deleted entry is ignored
      expect(res.body.tasksCompletedCount).toBe(1);
      expect(res.body.tasksActiveCount).toBe(2); // own open task + co-assigned one; deleted and foreign tasks excluded
      expect(res.body.tasksCompleted).toContain("P5 done task");
      expect(res.body.tasksCompleted).toContain("P5 open task");
      expect(res.body.tasksCompleted).toContain("P5 design work");
      expect(res.body.tasksCompleted).not.toContain("P5 deleted task");
      expect(res.body.tasksCompleted).not.toContain("someone else");
      expect(Array.isArray(res.body.projects)).toBe(true);
    });

    it("injects no boilerplate when there is nothing to report", async () => {
      const res = await root.get("/api/work-reports/auto-fill?startDate=2001-01-01&endDate=2001-01-02");
      expect(res.status).toBe(200);
      expect(res.body.totalHours).toBe(0);
      expect(res.body.tasksCompleted).not.toMatch(/Optimized|No major blockers|sprint deliverables/i);
      expect(res.body.challenges).toBeUndefined();
      expect(res.body.learnings).toBeUndefined();
    });

    it("rejects malformed or reversed dates with 400", async () => {
      expect((await empApi.get("/api/work-reports/auto-fill?startDate=banana")).status).toBe(400);
      expect((await empApi.get("/api/work-reports/auto-fill?startDate=2026-05-10&endDate=2026-05-01")).status).toBe(400);
    });
  });

  describe("access, list, notifications, delete (5.2-28)", () => {
    it("hydrates isDelegatedAdmin: a delegated admin sees every report, a plain employee only theirs", async () => {
      const id = await newReport();
      const delegated = await createUser({ systemRole: "EDITOR", name: "P5 Delegated" });
      await db.update(usersTable).set({ isDelegatedAdmin: true }).where(eq(usersTable.id, delegated.id));
      const list = await api(delegated.token).get("/api/work-reports");
      expect(list.status).toBe(200);
      expect(list.body.some((r: any) => r.id === id)).toBe(true);

      const other = await createUser({ systemRole: "EDITOR", name: "P5 Other" });
      const otherList = await api(other.token).get("/api/work-reports");
      expect(otherList.body.some((r: any) => r.id === id)).toBe(false);
      expect((await api(other.token).get(`/api/work-reports/${id}`)).status).toBe(403);
    });

    it("fails closed when the account no longer exists (no fake 'System User')", async () => {
      const ghost = await createUser({ systemRole: "SUPER_ADMIN", name: "P5 Ghost" });
      await db.delete(usersTable).where(eq(usersTable.id, ghost.id));
      const res = await api(ghost.token).get("/api/work-reports");
      expect([401, 403]).toContain(res.status);
    });

    it("paginates the list: array body, X-Total-Count, limit/offset honoured, limit clamped", async () => {
      await newReport();
      await newReport();
      const all = await root.get("/api/work-reports");
      expect(all.status).toBe(200);
      expect(Array.isArray(all.body)).toBe(true);
      const total = Number(all.headers["x-total-count"]);
      expect(total).toBeGreaterThanOrEqual(2);

      const one = await root.get("/api/work-reports?limit=1&offset=1");
      expect(one.body).toHaveLength(1);
      expect(Number(one.headers["x-total-count"])).toBe(total);
      expect(one.body[0].id).toBe(all.body[1].id);

      const huge = await root.get("/api/work-reports?limit=100000");
      expect(huge.status).toBe(200);
      expect(huge.body.length).toBeLessThanOrEqual(500);
      expect((await root.get("/api/work-reports?limit=abc")).status).toBe(400);
    });

    it("submit notifies the managers in one batch and not the sender", async () => {
      const id = await submitted();
      const rows = await db
        .select({ userId: notificationsTable.userId })
        .from(notificationsTable)
        .where(and(eq(notificationsTable.referenceId, id), eq(notificationsTable.referenceType, "WORK_REPORT")));
      const recipients = rows.map((r) => r.userId);
      expect(recipients).toContain(rootId);
      expect(recipients).toContain(manager.id);
      expect(recipients).not.toContain(emp.id);
    });

    it("writes an audit row for every transition (with the previous status on archive)", async () => {
      const id = await submitted();
      await managerApi.post(`/api/work-reports/${id}/approve`);
      await empApi.post(`/api/work-reports/${id}/archive`);
      const logs = await db.select().from(workReportAuditLogsTable).where(eq(workReportAuditLogsTable.reportId, id));
      const actions = logs.map((l) => l.action);
      expect(actions).toEqual(expect.arrayContaining(["CREATED_DRAFT", "SUBMITTED", "APPROVED", "ARCHIVED"]));
      const archived = logs.find((l) => l.action === "ARCHIVED")!;
      expect((archived.fieldsChanged as any[])[0]).toMatchObject({ field: "status", oldValue: "Approved", newValue: "Archived" });
    });

    it("delete keeps an audit record: an owner may delete only a Draft, a manager anything", async () => {
      const draft = await newReport();
      const sub = await submitted();
      const refused = await empApi.del(`/api/work-reports/${sub}`);
      expect(refused.status).toBe(400);

      expect((await empApi.del(`/api/work-reports/${draft}`)).status).toBe(200);
      expect((await root.get(`/api/work-reports/${draft}`)).status).toBe(404);
      const [audit] = await db
        .select()
        .from(auditLogsTable)
        .where(and(eq(auditLogsTable.action, "WORK_REPORT_DELETED"), eq(auditLogsTable.adminUserId, emp.id)));
      expect(audit).toBeTruthy();
      expect(audit.targetUserId).toBe(emp.id);
      expect(JSON.parse(audit.details!).id).toBe(draft);

      expect((await root.del(`/api/work-reports/${sub}`)).status).toBe(200);
    });

    it("delete is a soft delete: row kept with deleted_at, hidden from lists, lookups and further actions", async () => {
      const id = await submitted();
      const before = await root.get("/api/work-reports");
      expect(before.body.some((r: any) => r.id === id)).toBe(true);
      const totalBefore = Number(before.headers["x-total-count"]);

      expect((await managerApi.del(`/api/work-reports/${id}`)).status).toBe(200);

      const [row] = await db.select().from(workReportsTable).where(eq(workReportsTable.id, id));
      expect(row).toBeTruthy();
      expect(row.deletedAt).toBeInstanceOf(Date);
      expect(row.deletedBy).toBe(manager.id);
      const logs = await db.select().from(workReportAuditLogsTable).where(eq(workReportAuditLogsTable.reportId, id));
      expect(logs.map((l) => l.action)).toContain("DELETED");

      const after = await root.get("/api/work-reports");
      expect(after.body.some((r: any) => r.id === id)).toBe(false);
      expect(Number(after.headers["x-total-count"])).toBe(totalBefore - 1);
      expect((await empApi.get("/api/work-reports")).body.some((r: any) => r.id === id)).toBe(false);
      expect((await root.get(`/api/work-reports/${id}`)).status).toBe(404);
      expect((await root.get(`/api/work-reports/${id}/pdf`)).status).toBe(404);
      expect((await managerApi.post(`/api/work-reports/${id}/approve`)).status).toBe(404);
      expect((await managerApi.del(`/api/work-reports/${id}`)).status).toBe(404);
    });
  });

  describe("frontend gating matches the server", () => {
    it("the statuses where the UI shows Approve / Request Changes are exactly the server's allowed starts", () => {
      const all = ["Draft", "Submitted", "Resubmitted", "Under Review", "Needs Changes", "Approved", "Archived"];
      for (const s of all) {
        const uiShows = canReviewReport(s, true, false);
        expect(uiShows).toBe((ACTION_FROM.approve as readonly string[]).includes(s));
        expect(uiShows).toBe((ACTION_FROM["request-changes"] as readonly string[]).includes(s));
      }
    });
  });

  describe("letterhead (phase 4 check)", () => {
    it("the PDF letterhead comes from Settings > Company, not a hard-coded brand", async () => {
      const original = (await root.get("/api/settings/company")).body;
      try {
        await root.put("/api/settings/company", { legalName: "Phase Five Letterhead Co" });
        const id = await newReport();
        const res = await root.get(`/api/work-reports/${id}/pdf`);
        expect(res.status).toBe(200);
        expect(res.text).toContain("Phase Five Letterhead Co");
        expect(res.text).not.toContain("AGENCY OS"); // the default agency name
      } finally {
        await root.put("/api/settings/company", original);
      }
    });
  });
});
