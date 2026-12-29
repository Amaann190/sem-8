// Phase 5 follow-ups: content lifecycle columns and stage gates, share-token stability, the script template,
// task due-date comparison, leave scoping, proposal acceptance by tier and add-ons, invoice paging, and the daily
// absent sweep.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceTable,
  clientCalendarSharesTable,
  clientsTable,
  contentPostsTable,
  leaveRequestsTable,
  proposalsTable,
  quotationsTable,
  quotationItemsTable,
  schedulerLocksTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser, API_ORIGIN_HEADERS, type SeededUser } from "../security/helpers";
import { dueDateChanged } from "../../artifacts/api-server/src/routes/tasks";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { ABSENT_LOCK_NAME, runAbsentSweepTick } from "../../artifacts/api-server/src/services/attendanceScheduler";
import { priceProposalSelection, ProposalSelectionError } from "../../artifacts/api-server/src/lib/proposalPricing";
import { assertContentStatusChange, CONTENT_STATUS_TRANSITIONS } from "../../artifacts/api-server/src/lib/contentStages";

const clientIds: string[] = [];
const postIds: string[] = [];
const userIds: string[] = [];
const taskIds: string[] = [];
const proposalIds: string[] = [];
const leaveIds: string[] = [];
let root: SeededUser;

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
});

async function newClient(): Promise<string> {
  const [c] = await db.insert(clientsTable).values({ companyName: `P5 Followup ${crypto.randomBytes(3).toString("hex")}` }).returning({ id: clientsTable.id });
  clientIds.push(c.id);
  return c.id;
}

async function newPost(clientId: string, values: Record<string, unknown> = {}): Promise<string> {
  const [p] = await db.insert(contentPostsTable).values({ clientId, title: "P5 follow-up post", ...values } as any).returning({ id: contentPostsTable.id });
  postIds.push(p.id);
  return p.id;
}

beforeAll(async () => {
  root = await createRoot();
  userIds.push(root.id);
});

afterAll(async () => {
  if (leaveIds.length) await db.delete(leaveRequestsTable).where(inArray(leaveRequestsTable.id, leaveIds)).catch(() => {});
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)).catch(() => {});
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
  if (clientIds.length) {
    const quotes = await db.select({ id: quotationsTable.id }).from(quotationsTable).where(inArray(quotationsTable.clientId, clientIds));
    if (quotes.length) {
      await db.delete(quotationItemsTable).where(inArray(quotationItemsTable.quotationId, quotes.map((q) => q.id))).catch(() => {});
      await db.delete(quotationsTable).where(inArray(quotationsTable.id, quotes.map((q) => q.id))).catch(() => {});
    }
  }
  if (proposalIds.length) await db.delete(proposalsTable).where(inArray(proposalsTable.id, proposalIds)).catch(() => {});
  if (clientIds.length) {
    await db.delete(clientCalendarSharesTable).where(inArray(clientCalendarSharesTable.clientId, clientIds)).catch(() => {});
    await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds)).catch(() => {});
  }
  if (userIds.length) {
    await db.delete(attendanceTable).where(inArray(attendanceTable.userId, userIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, userIds)).catch(() => {});
  }
  await db.delete(schedulerLocksTable).where(eq(schedulerLocksTable.lockName, ABSENT_LOCK_NAME)).catch(() => {});
});

// ---------------------------------------------------------------------------------------------
describe("content: lifecycle columns on the list", () => {
  it("GET /api/content returns the delivery lifecycle columns for each post", async () => {
    const clientId = await newClient();
    const id = await newPost(clientId, { finalUploadStatus: "UPLOADED", finalFileName: "cut.mp4", publishingStatus: "PUBLISHED", verificationStatus: "EMPLOYEE_REPORTED", clientApprovalStatus: "PENDING" });
    const res = await as(root).get("/api/content").query({ clientId });
    expect(res.status).toBe(200);
    const post = res.body.find((p: any) => p.id === id);
    expect(post).toMatchObject({
      finalUploadStatus: "UPLOADED",
      finalFileName: "cut.mp4",
      publishingStatus: "PUBLISHED",
      verificationStatus: "EMPLOYEE_REPORTED",
      clientApprovalStatus: "PENDING",
    });
    for (const key of ["finalFileType", "finalStorageLocation", "publishedPlatform", "publishedUrl", "publicationProofUrl", "publishedAt", "verifiedAt", "clientApprovedAt"]) {
      expect(Object.keys(post)).toContain(key);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("content: stage gates", () => {
  it("internal-approve only works on an IN_REVIEW post (409 otherwise, 404 for unknown)", async () => {
    const clientId = await newClient();
    const idea = await newPost(clientId, { status: "IDEA" });
    const published = await newPost(clientId, { status: "PUBLISHED" });
    const review = await newPost(clientId, { status: "IN_REVIEW" });

    for (const id of [idea, published]) {
      const res = await as(root).post(`/api/content/${id}/internal-approve`);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("INVALID_TRANSITION");
      const [row] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id));
      expect(row.internalApprovalStatus).not.toBe("APPROVED");
    }
    const [stillPublished] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, published));
    expect(stillPublished.status).toBe("PUBLISHED");

    const ok = await as(root).post(`/api/content/${review}/internal-approve`);
    expect(ok.status).toBe(200);
    expect(ok.body.post.internalApprovalStatus).toBe("APPROVED");

    expect((await as(root).post(`/api/content/${crypto.randomUUID()}/internal-approve`)).status).toBe(404);
  });

  it("batch-approve approves only IN_REVIEW posts, reports the rest as skipped, and 409s when none qualify", async () => {
    const clientId = await newClient();
    const review = await newPost(clientId, { status: "IN_REVIEW" });
    const scripting = await newPost(clientId, { status: "SCRIPTING" });
    const posted = await newPost(clientId, { status: "POSTED" });

    const res = await as(root).post("/api/content/batch-approve", { ids: [review, scripting, posted] });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.skipped.sort()).toEqual([scripting, posted].sort());
    const rows = await db.select().from(contentPostsTable).where(inArray(contentPostsTable.id, [review, scripting, posted]));
    const byId = new Map(rows.map((r) => [r.id, r.status]));
    expect(byId.get(review)).toBe("ADMIN_APPROVED");
    expect(byId.get(scripting)).toBe("SCRIPTING");
    expect(byId.get(posted)).toBe("POSTED");

    const none = await as(root).post("/api/content/batch-approve", { ids: [scripting, posted] });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe("INVALID_TRANSITION");
    expect((await as(root).post("/api/content/batch-approve", { ids: ["not-a-uuid"] })).status).toBe(400);
  });

  it("PATCH status accepts allowed moves and refuses the rest with 409", async () => {
    const clientId = await newClient();
    const id = await newPost(clientId, { status: "IDEA" });
    const patch = (body: any) => as(root).patch(`/api/content/${id}`, body);

    expect((await patch({ status: "SHOOTING" })).status).toBe(200); // forward
    expect((await patch({ status: "SCRIPTING" })).status).toBe(200); // back
    expect((await patch({ title: "renamed", status: "SCRIPTING" })).status).toBe(200); // same status is not a move
    const toApproved = await patch({ status: "ADMIN_APPROVED" });
    expect(toApproved.status).toBe(409);
    expect(toApproved.body.error.code).toBe("INVALID_TRANSITION");
    expect((await patch({ status: "PUBLISHED" })).status).toBe(409);
    expect((await patch({ status: "SCHEDULED" })).status).toBe(409);
    const [row] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id));
    expect(row.status).toBe("SCRIPTING");

    const published = await newPost(clientId, { status: "PUBLISHED" });
    const locked = await as(root).patch(`/api/content/${published}`, { status: "IDEA" });
    expect(locked.status).toBe(409);
  });

  it("SCHEDULED needs both approvals and a scheduled date", () => {
    const base = { approvalStatus: "PENDING", internalApprovalStatus: "PENDING", scheduledAt: null };
    expect(() => assertContentStatusChange("ADMIN_APPROVED", "SCHEDULED", base)).toThrow(/Approve the post/);
    const approved = { approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", scheduledAt: null };
    expect(() => assertContentStatusChange("ADMIN_APPROVED", "SCHEDULED", approved)).toThrow(/scheduled date/);
    expect(() => assertContentStatusChange("ADMIN_APPROVED", "SCHEDULED", approved, { scheduledAt: "2031-01-01" })).not.toThrow();
    // a post that is merely IN_REVIEW cannot jump to SCHEDULED at all
    expect(() => assertContentStatusChange("IN_REVIEW", "SCHEDULED", { ...approved, scheduledAt: "2031-01-01" })).toThrow(/cannot move/);
  });

  it("the table has no way out of a final status and none into ADMIN_APPROVED", () => {
    for (const final of ["PUBLISHED", "POSTED", "COMPLETED", "CANCELLED"] as const) {
      expect(CONTENT_STATUS_TRANSITIONS[final]).toEqual([]);
    }
    for (const [from, targets] of Object.entries(CONTENT_STATUS_TRANSITIONS)) {
      if (from !== "SCHEDULED") expect(targets).not.toContain("ADMIN_APPROVED");
    }
  });

  it("an assigned publisher can mark an approved SCHEDULED post POSTED, but not an unapproved or an IDEA post", async () => {
    const publisher = await createUser({ systemRole: "EDITOR", allowedModules: ["content"], name: "P5 Publisher" });
    userIds.push(publisher.id);
    const clientId = await newClient();
    const scheduled = await newPost(clientId, { status: "IN_REVIEW", publisherId: publisher.id, scheduledAt: "2099-01-01" });
    expect((await as(root).post(`/api/content/${scheduled}/approve`)).status).toBe(200);
    expect((await as(root).patch(`/api/content/${scheduled}`, { status: "SCHEDULED" })).status).toBe(200);
    // Old data: scheduled before both approvals were required.
    const unapproved = await newPost(clientId, { status: "SCHEDULED", publisherId: publisher.id });
    const idea = await newPost(clientId, { status: "IDEA", publisherId: publisher.id });
    expect((await as(publisher).patch(`/api/content/${scheduled}`, { status: "POSTED" })).status).toBe(200);
    expect((await as(publisher).patch(`/api/content/${unapproved}`, { status: "POSTED" })).status).toBe(409);
    expect((await as(publisher).patch(`/api/content/${idea}`, { status: "POSTED" })).status).toBe(409);
  });
});

// ---------------------------------------------------------------------------------------------
describe("content: share links keep their token", () => {
  it("POST /content/shares returns the existing link unchanged; only rotate:true issues a new token", async () => {
    const clientId = await newClient();
    const first = await as(root).post("/api/content/shares", { clientId, label: "Q1" });
    expect(first.status).toBe(201);
    const token = first.body.shareToken;

    const again = await as(root).post("/api/content/shares", { clientId });
    expect(again.status).toBe(200);
    expect(again.body.shareToken).toBe(token);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.label).toBe("Q1");

    const relabel = await as(root).post("/api/content/shares", { clientId, label: "Q2" });
    expect(relabel.body.shareToken).toBe(token);
    expect(relabel.body.label).toBe("Q2");

    const rotated = await as(root).post("/api/content/shares", { clientId, rotate: true });
    expect(rotated.status).toBe(200);
    expect(rotated.body.shareToken).not.toBe(token);
    expect(rotated.body.id).toBe(first.body.id);
  });

  it("a revoked link is not revived: asking again issues a fresh token", async () => {
    const clientId = await newClient();
    const first = await as(root).post("/api/content/shares", { clientId });
    await db.update(clientCalendarSharesTable).set({ isRevoked: "true" }).where(eq(clientCalendarSharesTable.id, first.body.id));
    const again = await as(root).post("/api/content/shares", { clientId });
    expect(again.body.shareToken).not.toBe(first.body.shareToken);
    expect(again.body.isRevoked).toBe("false");
  });
});

// ---------------------------------------------------------------------------------------------
describe("ai-script-generate is a labelled template without invented claims", () => {
  it("labels the draft and contains no statistics, multipliers or promises", async () => {
    const res = await as(root).post("/api/content/ai-script-generate", { topic: "Spring sale", clientName: "Acme" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ generated: false, source: "template", isTemplate: true, label: "TEMPLATE DRAFT" });
    expect(res.body.scriptBody).toContain("TEMPLATE DRAFT");
    expect(res.body.scriptBody).toContain("Spring sale");
    const everything = JSON.stringify(res.body).replace(/"id":"[0-9a-f-]{36}"/g, "");
    expect(everything).not.toMatch(/\d+\s*%/); // no percentages
    expect(everything).not.toMatch(/\b\dx\b/i); // no "3x" claims
    expect(everything).not.toMatch(/\b(80\/20|cheat sheet|playbook|3-step|free)\b/i);
    expect(everything).not.toMatch(/\b\d{2,}\b/); // no invented numbers anywhere (ids are removed above)
  });
});

// ---------------------------------------------------------------------------------------------
describe("tasks: due date compared by value", () => {
  it("dueDateChanged treats equal instants as unchanged", () => {
    const a = new Date("2031-05-01T00:00:00.000Z");
    expect(dueDateChanged(new Date("2031-05-01T00:00:00.000Z"), a)).toBe(false);
    expect(dueDateChanged("2031-05-01T00:00:00.000Z", a)).toBe(false);
    expect(dueDateChanged(new Date("2031-05-02T00:00:00.000Z"), a)).toBe(true);
    expect(dueDateChanged(new Date("2031-05-02T00:00:00.000Z"), null)).toBe(true);
    expect(dueDateChanged(null, a)).toBe(false);
    expect(dueDateChanged(undefined, a)).toBe(false);
  });

  it("PATCH with the same dueDate does not send a deadline notification; a new date does", async () => {
    const assignee = await createUser({ systemRole: "EDITOR", name: "P5 Task Assignee" });
    userIds.push(assignee.id);
    const due = new Date("2031-06-10T00:00:00.000Z");
    const [t] = await db.insert(tasksTable).values({ title: "P5 deadline task", status: "TODO", assigneeId: assignee.id, dueDate: due, approvalStatus: "APPROVED" } as any).returning({ id: tasksTable.id });
    taskIds.push(t.id);

    const spy = vi.spyOn(NotificationService, "createNotification").mockResolvedValue(undefined as any);
    try {
      const same = await as(root).patch(`/api/tasks/${t.id}`, { dueDate: due.toISOString() });
      expect(same.status).toBe(200);
      expect(spy.mock.calls.filter(([n]: any) => String(n?.title).includes("Deadline Changed"))).toHaveLength(0);

      const changed = await as(root).patch(`/api/tasks/${t.id}`, { dueDate: "2031-06-12T00:00:00.000Z" });
      expect(changed.status).toBe(200);
      const calls = spy.mock.calls.filter(([n]: any) => String(n?.title).includes("Deadline Changed"));
      expect(calls).toHaveLength(1);
      expect((calls[0][0] as any).message).toContain("2031-06-12");
    } finally {
      spy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("leaves: GET /leaves is scoped to the caller unless they can decide leave", () => {
  it("an employee, and a non-manager who runs the task workspace, only see their own leaves", async () => {
    const employee = await createUser({ systemRole: "EDITOR", name: "P5 Leave Employee" });
    const lead = await createUser({ systemRole: "EDITOR", allowedModules: ["projects", "tasks"], name: "P5 Workspace Lead" });
    const manager = await createUser({ systemRole: "MANAGER", name: "P5 Leave Manager" });
    userIds.push(employee.id, lead.id, manager.id);
    const rows = await db
      .insert(leaveRequestsTable)
      .values([
        { userId: employee.id, type: "CASUAL", startDate: "2031-03-03", endDate: "2031-03-03", status: "PENDING" },
        { userId: lead.id, type: "SICK", startDate: "2031-03-04", endDate: "2031-03-04", status: "PENDING" },
      ] as any)
      .returning({ id: leaveRequestsTable.id });
    leaveIds.push(...rows.map((r) => r.id));

    for (const user of [employee, lead]) {
      const res = await as(user).get("/api/leaves");
      expect(res.status).toBe(200);
      expect(res.body.every((l: any) => l.userId === user.id)).toBe(true);
      expect(res.body.length).toBe(1);
      // asking for somebody else's leaves does not widen the result
      const other = await as(user).get("/api/leaves").query({ userId: user === employee ? lead.id : employee.id });
      expect(other.body.every((l: any) => l.userId === user.id)).toBe(true);
    }

    const all = await as(manager).get("/api/leaves");
    const ids = new Set(all.body.map((l: any) => l.userId));
    expect(ids.has(employee.id) && ids.has(lead.id)).toBe(true);
    const filtered = await as(root).get("/api/leaves").query({ userId: employee.id });
    expect(filtered.body.every((l: any) => l.userId === employee.id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("proposal accept honours the chosen tier and add-ons", () => {
  const tiers = [
    { id: "t-basic", name: "Basic", price: 10000, description: "", features: [] },
    { id: "t-pro", name: "Pro", price: 25000, description: "", features: [] },
  ];
  const addOns = [
    { id: "a-seo", name: "SEO audit", price: 4000, description: "" },
    { id: "a-ads", name: "Ad setup", price: 1500.5, description: "" },
  ];

  async function newProposal(values: Record<string, unknown>): Promise<{ id: string; token: string; clientId: string }> {
    const clientId = await newClient();
    const token = crypto.randomBytes(12).toString("hex");
    const [p] = await db
      .insert(proposalsTable)
      .values({ title: "P5 Proposal", clientId, status: "SENT", shareToken: token, ...values } as any)
      .returning({ id: proposalsTable.id });
    proposalIds.push(p.id);
    return { id: p.id, token, clientId };
  }
  const accept = (token: string, body: any) => request(app).post(`/api/public/proposals/${token}/accept`).send({ signatureName: "Jane Client", ...body });

  it("prices the quotation from the chosen tier plus selected add-ons, ignoring the stored value", async () => {
    const { id, token, clientId } = await newProposal({ value: 999, pricingTiers: tiers, optionalAddOns: addOns });
    const res = await accept(token, { selectedTierId: "t-pro", selectedAddOnIds: ["a-seo", "a-ads", "a-seo"] });
    expect(res.status).toBe(200);
    expect(res.body.proposal.selectedTierId).toBe("t-pro");
    expect(res.body.proposal.selectedAddOnIds).toEqual(["a-seo", "a-ads"]);

    const [row] = await db.select().from(proposalsTable).where(eq(proposalsTable.id, id));
    expect(Number(row.value)).toBe(30500.5);
    const [quote] = await db.select().from(quotationsTable).where(eq(quotationsTable.clientId, clientId));
    expect(Number(quote.subtotal)).toBe(30500.5);
    const items = await db.select().from(quotationItemsTable).where(eq(quotationItemsTable.quotationId, quote.id));
    expect(items).toHaveLength(3);
    expect(items.map((i) => Number(i.unitPrice)).sort((a, b) => a - b)).toEqual([1500.5, 4000, 25000]);
  });

  it("rejects an unknown tier or add-on, and a missing tier when the proposal has tiers (nothing is signed)", async () => {
    const { id, token } = await newProposal({ pricingTiers: tiers, optionalAddOns: addOns });
    expect((await accept(token, { selectedTierId: "t-nope" })).status).toBe(400);
    expect((await accept(token, { selectedTierId: "t-basic", selectedAddOnIds: ["a-nope"] })).status).toBe(400);
    expect((await accept(token, { selectedTierId: "t-basic", selectedAddOnIds: "a-seo" })).status).toBe(400);
    const missing = await accept(token, {});
    expect(missing.status).toBe(400);
    const [row] = await db.select().from(proposalsTable).where(eq(proposalsTable.id, id));
    expect(row.signedAt).toBeNull();
    expect(row.status).toBe("SENT");
    // the same link still accepts a valid choice
    expect((await accept(token, { selectedTierId: "t-basic" })).status).toBe(200);
  });

  it("a proposal without tiers is priced from its value plus add-ons", async () => {
    const { token, clientId } = await newProposal({ value: 12000, pricingTiers: [], optionalAddOns: addOns });
    const res = await accept(token, { selectedAddOnIds: ["a-seo"] });
    expect(res.status).toBe(200);
    const [quote] = await db.select().from(quotationsTable).where(eq(quotationsTable.clientId, clientId));
    expect(Number(quote.subtotal)).toBe(16000);
  });

  it("the public payload carries the GST rate used for the quotation", async () => {
    const { token } = await newProposal({ value: 100 });
    const res = await request(app).get(`/api/public/proposals/${token}`);
    expect(res.status).toBe(200);
    expect(typeof res.body.taxPercent).toBe("number");
  });

  it("priceProposalSelection (unit): tier price + add-ons, base value when no tiers", () => {
    const p = priceProposalSelection({ title: "T", value: 1, pricingTiers: tiers, optionalAddOns: addOns }, "t-basic", ["a-ads"]);
    expect(p.subtotal).toBe(11500.5);
    expect(p.items.map((i) => i.unitPrice)).toEqual([10000, 1500.5]);
    expect(() => priceProposalSelection({ title: "T", pricingTiers: tiers }, undefined, [])).toThrow(ProposalSelectionError);
    expect(priceProposalSelection({ title: "T", value: 500 }, undefined, undefined).subtotal).toBe(500);
    expect(priceProposalSelection({ title: "T", pricingTiers: tiers, selectedTierId: "t-pro" }, undefined, []).subtotal).toBe(25000);
  });
});

// ---------------------------------------------------------------------------------------------
describe("invoices list paging is optional", () => {
  it("returns everything without params and slices with limit/offset; X-Total-Count is always set", async () => {
    const all = await as(root).get("/api/invoices");
    expect(all.status).toBe(200);
    const total = Number(all.headers["x-total-count"]);
    expect(total).toBe(all.body.length);

    const page1 = await as(root).get("/api/invoices").query({ limit: 1 });
    expect(page1.status).toBe(200);
    expect(page1.body.length).toBe(Math.min(1, total));
    expect(Number(page1.headers["x-total-count"])).toBe(total);
    if (total > 1) {
      const page2 = await as(root).get("/api/invoices").query({ limit: 1, offset: 1 });
      expect(page2.body[0].id).toBe(all.body[1].id);
      expect(page1.body[0].id).toBe(all.body[0].id);
    }
    expect((await as(root).get("/api/invoices").query({ limit: "abc" })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe("daily absent sweep (attendance scheduler)", () => {
  // 2025-03-12 01:00 IST: the IST day that just ended is Tuesday 2025-03-11, a normal working day.
  const now = new Date("2025-03-12T01:00:00+05:30");
  const target = "2025-03-11";

  it("marks the previous IST day once, is idempotent, and does not run twice", async () => {
    const staff = await createUser({ systemRole: "EDITOR", name: "P5 Absent Staff" });
    const onLeave = await createUser({ systemRole: "EDITOR", name: "P5 Leave Staff" });
    const present = await createUser({ systemRole: "EDITOR", name: "P5 Present Staff" });
    userIds.push(staff.id, onLeave.id, present.id);
    await db.update(usersTable).set({ createdAt: new Date("2025-01-01T00:00:00Z") }).where(inArray(usersTable.id, [staff.id, onLeave.id, present.id]));
    const [leave] = await db
      .insert(leaveRequestsTable)
      .values({ userId: onLeave.id, type: "CASUAL", startDate: target, endDate: target, status: "APPROVED" } as any)
      .returning({ id: leaveRequestsTable.id });
    leaveIds.push(leave.id);
    await db.insert(attendanceTable).values({ userId: present.id, date: target, status: "PRESENT", checkInAt: new Date("2025-03-11T04:00:00Z") } as any);
    await db.delete(schedulerLocksTable).where(eq(schedulerLocksTable.lockName, ABSENT_LOCK_NAME));

    // two instances racing: exactly one runs it
    const [a, b] = await Promise.all([runAbsentSweepTick({ now }), runAbsentSweepTick({ now })]);
    expect([a.executed, b.executed].sort()).toEqual([false, true]);
    expect(a.date).toBe(target);

    const rows = await db.select().from(attendanceTable).where(inArray(attendanceTable.userId, [staff.id, onLeave.id, present.id]));
    const status = new Map(rows.filter((r) => r.date === target).map((r) => [r.userId, r.status]));
    expect(status.get(staff.id)).toBe("ABSENT");
    expect(status.get(onLeave.id)).toBe("ON_LEAVE");
    expect(status.get(present.id)).toBe("PRESENT");

    // later ticks on the same day do nothing; the date is recorded
    const again = await runAbsentSweepTick({ now: new Date(now.getTime() + 3 * 3600_000) });
    expect(again.executed).toBe(false);
    const [lock] = await db.select().from(schedulerLocksTable).where(eq(schedulerLocksTable.lockName, ABSENT_LOCK_NAME));
    expect(lock.lastRunKey).toBe(target);
    const count = rows.filter((r) => r.date === target).length;
    expect(count).toBe(3);

    // the next IST day is a new run
    const next = await runAbsentSweepTick({ now: new Date("2025-03-13T00:30:00+05:30") });
    expect(next.executed).toBe(true);
    expect(next.date).toBe("2025-03-12");

    await db.delete(attendanceTable).where(inArray(attendanceTable.date, [target, "2025-03-12"]));
  });
});
