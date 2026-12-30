// Body checks of the client links (routes/publicCalendar.ts) and of ideation (routes/ideation.ts): what is refused, in
// which order, and that the emptiest and the fullest body the web app sends are still stored in full.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  approvalRequestsTable,
  auditLogsTable,
  clientCalendarSharesTable,
  clientsTable,
  contentIdeasTable,
  contentPostsTable,
  ideaReferencesTable,
  monthlyContentPlansTable,
  proposalsTable,
  quotationsTable,
  tasksTable,
  usersTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

let root: SeededUser;
let outsider: SeededUser; // signed in, without any ideation permission
let clientId: string;
let share: string;
const taskIds: string[] = [];
const ideaIds: string[] = [];

const newShare = async (values: Partial<typeof clientCalendarSharesTable.$inferInsert> = {}) =>
  (await db.insert(clientCalendarSharesTable).values({ clientId, shareToken: crypto.randomUUID(), isRevoked: "false", ...values }).returning())[0].shareToken;
/** A post the client can decide on. */
const newPost = async () =>
  (
    await db
      .insert(contentPostsTable)
      .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", internalApprovalStatus: "APPROVED", scheduledAt: "2099-01-01" })
      .returning()
  )[0];
const newProposal = async (values: Partial<typeof proposalsTable.$inferInsert> = {}) =>
  (await db.insert(proposalsTable).values({ title: "Offer", clientId, status: "SENT", value: 1000, shareToken: crypto.randomUUID(), ...values }).returning())[0];
const newIdea = async (values: Partial<typeof contentIdeasTable.$inferInsert> = {}) => {
  const [idea] = await db.insert(contentIdeasTable).values({ clientId, title: "Idea", month: "2027-03", ...values }).returning();
  ideaIds.push(idea.id);
  return idea;
};
const postRow = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const proposalRow = async (id: string) => (await db.select().from(proposalsTable).where(eq(proposalsTable.id, id)))[0];
const ideaRow = async (id: string) => (await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.id, id)))[0];
const referencesOf = (ideaId: string) => db.select().from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, ideaId));
const countOf = async (table: typeof contentPostsTable | typeof contentIdeasTable | typeof monthlyContentPlansTable) =>
  (await db.select({ id: table.id }).from(table).where(eq(table.clientId, clientId))).length;

/** A call from a client link: no account. */
const send = (path: string, body: object = {}) => request(app).post(`/api/public/${path}`).set(API_ORIGIN_HEADERS).send(body);
const ideation = (method: "post" | "patch", path: string, body: object, token: string | null = root.token) =>
  request(app)[method](`/api/ideation/${path}`).set(API_ORIGIN_HEADERS).set(token ? bearer(token) : {}).send(body);

const BAD_VERSION = "version must be the version number of the post you opened";
const NO_REFERENCE = "At least a reference URL, uploaded file, or note is required";

beforeAll(async () => {
  // Notices are written after the answer, so they could not be cleaned up reliably.
  vi.spyOn(NotificationService, "notifyAdminsAndManagers").mockResolvedValue(undefined as never);
  vi.spyOn(NotificationService, "createNotification").mockResolvedValue(undefined as never);
  root = await createRoot();
  outsider = await createUser({ systemRole: "EDITOR", allowedModules: [] });
  clientId = await createClient();
  share = await newShare();
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (ideaIds.length) {
    await db.delete(approvalRequestsTable).where(inArray(approvalRequestsTable.entityId, ideaIds));
    await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.entityId, ideaIds));
  }
  await db.delete(quotationsTable).where(eq(quotationsTable.clientId, clientId));
  await db.delete(proposalsTable).where(eq(proposalsTable.clientId, clientId));
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId)); // removes the shares, plans and ideas too
  const userIds = [root.id, outsider.id];
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, userIds));
  await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

const calendar = (rest: string) => ["calendar", "content", "content-calendar"].map((name) => `${name}/:token/${rest}`);
const PROPOSAL = ["proposals/:token/accept", "proposals/:token/sign"];

describe("a client link with a body that cannot be used", () => {
  const CASES: [addresses: string[], body: object, field: string, message?: string][] = [
    [calendar("approve/:post"), { version: "1" }, "version", BAD_VERSION],
    [calendar("approve/:post"), { version: null }, "version", BAD_VERSION],
    [calendar("reject/:post"), { reason: 5 }, "reason"],
    [calendar("request-changes/:post"), { subject: "Logo", attachmentUrl: { url: "https://example.com" } }, "attachmentUrl"],
    [calendar("ideas"), { description: "Lamps" }, "title", "title is required"],
    [calendar("ideas"), { title: "Idea", description: ["Lamps"] }, "description"],
    [calendar("posts/:post/pin-comment"), {}, "comment", "comment is required"],
    [calendar("posts/:post/pin-comment"), { comment: "Look here", authorName: 5 }, "authorName"],
    [PROPOSAL, {}, "signatureName", "signatureName is required"],
    [PROPOSAL, { signatureName: "Asha Rao", selectedAddOnIds: "addon-1" }, "selectedAddOnIds"],
  ];

  it.each(CASES)("%j %j answers 400 for %s, the same whether the link exists or not, and changes nothing", async (addresses, body, field, message) => {
    const post = await newPost();
    const proposal = await newProposal();
    const posts = await countOf(contentPostsTable);
    const tokens = addresses === PROPOSAL
      ? [proposal.shareToken!, (await newProposal({ status: "REVOKED" })).shareToken!, crypto.randomUUID()]
      : [share, await newShare({ isRevoked: "true" }), crypto.randomUUID()];
    const answers = [];
    for (const address of addresses) {
      for (const token of tokens) {
        const res = await send(address.replace(":token", token).replace(":post", post.id), body);
        expect([res.status, res.body.error?.code, res.body.error?.field], res.request.url).toEqual([400, "VALIDATION_ERROR", field]);
        answers.push(res.body);
      }
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0].error.details.map((d: { path: string }) => d.path)).toEqual([field]);
    if (message) expect(answers[0].error.message).toBe(message);

    expect(await postRow(post.id)).toEqual(post);
    expect(await proposalRow(proposal.id)).toEqual(proposal);
    expect(await countOf(contentPostsTable)).toBe(posts);
  });

  it("a long list of wrong add-on ids gets a short answer, so nobody can hold up the server without a login", async () => {
    const proposal = await newProposal();
    const selectedAddOnIds = new Array(100_000).fill(1);
    for (const [body, message] of [
      [{ selectedAddOnIds }, "signatureName is required"],
      [{ signatureName: "Asha Rao", selectedAddOnIds }, "Unknown add-on"],
    ] as const) {
      const res = await send(`proposals/${proposal.shareToken}/accept`, body);
      expect([res.status, res.body.error?.message]).toEqual([400, message]);
      expect(res.text.length).toBeLessThan(10_000);
    }
    expect(await proposalRow(proposal.id)).toEqual(proposal);
  });

  it("with an empty text the client still reads what is missing", async () => {
    const post = await newPost();
    const proposal = await newProposal();
    for (const [path, body, message] of [
      [`calendar/${share}/ideas`, { title: " ", description: "", platform: "INSTAGRAM", contentType: "REEL", category: "" }, "Idea title is required"],
      [`calendar/${share}/posts/${post.id}/pin-comment`, { comment: "" }, "Comment text is required"],
      [`proposals/${proposal.shareToken}/accept`, { signatureName: "", selectedAddOnIds: [] }, "Full signature name is required to accept"],
    ] as const) {
      const res = await send(path, body);
      expect([res.status, res.body.error?.message], path).toEqual([400, message]);
    }
  });
});

// The bodies of components/calendar/use-public-calendar.ts and pages/proposal-share.tsx.
describe("a client link with the bodies the web app sends", () => {
  it("approve", async () => {
    for (const withVersion of [true, false]) {
      const post = await newPost();
      const res = await send(`calendar/${share}/approve/${post.id}`, { version: withVersion ? post.version : undefined });
      expect(res.status, res.text).toBe(200);
      expect(await postRow(post.id)).toMatchObject({ status: "ADMIN_APPROVED", approvalStatus: "APPROVED" });
    }
  });

  it("reject", async () => {
    const [full, empty] = [await newPost(), await newPost()];
    expect((await send(`calendar/${share}/reject/${full.id}`, { reason: "Off brand", version: full.version })).status).toBe(200);
    expect(await postRow(full.id)).toMatchObject({ approvalStatus: "REJECTED", rejectionNote: "Off brand" });
    expect((await send(`calendar/${share}/reject/${empty.id}`, { reason: "", version: empty.version })).status).toBe(200);
    expect(await postRow(empty.id)).toMatchObject({ approvalStatus: "REJECTED", rejectionNote: "Rejected by client" });
  });

  it("request changes", async () => {
    const [full, empty] = [await newPost(), await newPost()];
    const sent = { subject: "Caption", category: "CAPTION", description: "Shorter, please", priority: "HIGH", attachmentUrl: "https://example.com/a.png" };
    expect((await send(`calendar/${share}/request-changes/${full.id}`, { ...sent, version: full.version })).status).toBe(200);
    const stored = await postRow(full.id);
    expect(stored).toMatchObject({ approvalStatus: "NEEDS_CHANGES", rejectionNote: "Caption: Shorter, please" });
    expect(stored.comments?.[0].comment).toBe(
      "[CLIENT REVISION REQUEST - CAPTION - HIGH]\nSubject: Caption\nDescription: Shorter, please\nAttachment: https://example.com/a.png",
    );

    const nothing = { subject: "", category: "", description: "", priority: "", attachmentUrl: "", version: empty.version };
    expect((await send(`calendar/${share}/request-changes/${empty.id}`, nothing)).status).toBe(200);
    expect((await postRow(empty.id)).comments?.[0].comment).toBe(
      "[CLIENT REVISION REQUEST - GENERAL - NORMAL]\nSubject: Revision Requested\nDescription: No details provided",
    );
  });

  it("an idea", async () => {
    const full = await send(`calendar/${share}/ideas`, { title: "Festive reel", description: "Lamps", platform: "YOUTUBE", contentType: "SHORTS", category: "FESTIVE" });
    expect(full.status, full.text).toBe(201);
    expect(await postRow(full.body.id)).toMatchObject({
      clientId, title: "Festive reel", caption: "Lamps", ideation: "Lamps", platform: "YOUTUBE", contentType: "SHORTS", format: "FESTIVE", status: "IDEA",
    });
    const empty = await send(`calendar/${share}/ideas`, { title: "Festive reel", description: "", platform: "INSTAGRAM", contentType: "REEL", category: "" });
    expect(empty.status, empty.text).toBe(201);
    expect(await postRow(empty.body.id)).toMatchObject({ title: "Festive reel", caption: null, ideation: null, platform: "INSTAGRAM", contentType: "REEL", format: "CLIENT_IDEA" });
  });

  it("a signature", async () => {
    const full = await newProposal({
      pricingTiers: [{ id: "tier-1", name: "Basic", price: 5000, description: "", features: [] }],
      optionalAddOns: [{ id: "addon-1", name: "Ads", price: 2000, description: "" }],
    });
    const res = await send(`proposals/${full.shareToken}/accept`, { selectedTierId: "tier-1", selectedAddOnIds: ["addon-1"], signatureName: "Asha Rao" });
    expect(res.status, res.text).toBe(200);
    expect(await proposalRow(full.id)).toMatchObject({ status: "APPROVED", signatureName: "Asha Rao", selectedTierId: "tier-1", selectedAddOnIds: ["addon-1"], value: 7000 });

    const empty = await newProposal();
    expect((await send(`proposals/${empty.shareToken}/accept`, { selectedAddOnIds: [], signatureName: "Asha Rao" })).status).toBe(200);
    expect(await proposalRow(empty.id)).toMatchObject({ status: "APPROVED", signatureName: "Asha Rao", selectedAddOnIds: [], value: 1000 });
  });
});

describe("ideation with a body that cannot be used", () => {
  const CASES: [method: "post" | "patch", path: string, body: object, field: string, message?: string][] = [
    ["post", "plans", { clientId: 5, month: "2027-03" }, "clientId"],
    ["post", "plans", { clientId: "x", month: "2027-03", targets: { REEL: "four" } }, "targets"],
    ["post", "ideas", { clientId: "x" }, "title", "title is required"],
    ["patch", "ideas/:id", { title: 5 }, "title"],
    ["post", "ideas/:id/references", { url: 5 }, "url"],
    ["post", "ideas/:id/review", { comment: "Fine" }, "action", "action is required"],
    ["post", "ideas/:id/review", { action: "APPROVED", promoteToProduction: "no" }, "promoteToProduction"],
  ];

  it.each(CASES)("%s %s %j: 401 without a login, 403 without the permission, then 400 for %s", async (method, path, body, field, message) => {
    const idea = await newIdea({ status: "SUBMITTED_FOR_REVIEW" });
    const before = [await countOf(contentIdeasTable), await countOf(monthlyContentPlansTable), await countOf(contentPostsTable)];
    const address = path.replace(":id", idea.id);
    expect((await ideation(method, address, body, null)).status).toBe(401);
    expect((await ideation(method, address, body, outsider.token)).status).toBe(403);
    const res = await ideation(method, address, body);
    expect([res.status, res.body.error?.code, res.body.error?.field], res.text).toEqual([400, "VALIDATION_ERROR", field]);
    if (message) expect(res.body.error.message).toBe(message);

    expect(await ideaRow(idea.id)).toEqual(idea);
    expect(await referencesOf(idea.id)).toEqual([]);
    expect([await countOf(contentIdeasTable), await countOf(monthlyContentPlansTable), await countOf(contentPostsTable)]).toEqual(before);
  });
});

describe("references sent with a new idea", () => {
  const create = async (references: unknown) => {
    const before = await countOf(contentIdeasTable);
    const res = await ideation("post", "ideas", { clientId, title: "With references", month: "2027-03", references });
    if (res.status === 201) ideaIds.push(res.body.id);
    else expect(await countOf(contentIdeasTable)).toBe(before);
    return res;
  };
  const good = { type: "URL", title: "", url: "https://example.com/a", notes: "" };

  it.each([[null], ["https://example.com/b"], [5], [["https://example.com/b"]]])("%j in the list is refused by the body check", async (entry) => {
    for (const list of [[entry], [good, entry]]) {
      const res = await create(list);
      expect([res.status, res.body.error?.code, res.body.error?.field], res.text).toEqual([400, "VALIDATION_ERROR", "references"]);
      expect(res.body.error.message).toContain(`references.${list.length - 1}: `);
    }
  });

  it.each([[{}], [{ type: "URL", title: "Only a title" }], [{ url: "", fileUrl: null, notes: "" }]])(
    "%j has no link, file or note: refused with the same message as when it is added later",
    async (entry) => {
      const idea = await newIdea();
      const later = await ideation("post", `ideas/${idea.id}/references`, entry);
      expect([later.status, later.body.error?.message]).toEqual([400, NO_REFERENCE]);
      expect(await referencesOf(idea.id)).toEqual([]);
      for (const list of [[entry], [good, entry]]) {
        const res = await create(list);
        expect([res.status, res.body.error?.message], res.text).toEqual([400, NO_REFERENCE]);
      }
    },
  );

  it("a link, a file or a note is enough, and no list or an empty one is fine", async () => {
    const res = await create([good, { fileUrl: "/api/uploads/ref.png" }, { type: "INTERNAL_NOTE", notes: "Like last year" }]);
    expect(res.status, res.text).toBe(201);
    const stored = await referencesOf(res.body.id);
    expect(stored.map((r) => r.url ?? r.fileUrl ?? r.notes).sort()).toEqual(["/api/uploads/ref.png", "Like last year", "https://example.com/a"]);
    for (const none of [undefined, []]) expect((await create(none)).status).toBe(201);
  });
});

// The bodies of pages/ideation.tsx, and of the demo seed for the notes of a plan.
describe("ideation with the bodies the web app sends", () => {
  const TEXTS = [
    "campaignName", "contentPillar", "mainConcept", "creativeDirection", "objective", "targetAudience", "hook", "outline", "captionDirection", "cta", "requiredAssets",
  ];
  const texts = (value: (name: string) => string | null) => Object.fromEntries(TEXTS.map((name) => [name, value(name)]));
  const full = () => ({
    clientId, title: "Festive reel", month: "2027-04", proposedDate: "2027-04-30", contentType: "CAROUSEL", complexity: "HIGH",
    ...texts((name) => `Text of ${name}`), assignedIdeatorId: outsider.id, reviewerId: root.id,
  });
  const cleared = () => ({
    clientId, title: "Festive reel", month: "2027-04", proposedDate: "", contentType: "REEL", complexity: "MEDIUM",
    ...texts(() => ""), assignedIdeatorId: "", reviewerId: "",
  });
  const clearedRow = () => ({ ...cleared(), ...texts(() => null), proposedDate: null, reviewerId: null });

  it("a plan, new and changed", async () => {
    const targets = { REEL: 4, STATIC_POST: 2, CAROUSEL: 1, STORY: 8, AD: 0, OTHER: 0 };
    const created = await ideation("post", "plans", { clientId, month: "2027-04", targets, notes: "Plan for the month." });
    expect(created.status, created.text).toBe(201);
    const row = async () => (await db.select().from(monthlyContentPlansTable).where(eq(monthlyContentPlansTable.id, created.body.id)))[0];
    expect(await row()).toMatchObject({ clientId, month: "2027-04", targets, notes: "Plan for the month.", status: "ACTIVE" });

    const changed = await ideation("post", "plans", { clientId, month: "2027-04", targets: { ...targets, REEL: 9 } });
    expect(changed.status, changed.text).toBe(200);
    expect(await row()).toMatchObject({ targets: { ...targets, REEL: 9 }, notes: "Plan for the month.", status: "ACTIVE" });
  });

  it("a new idea, filled in and almost empty", async () => {
    const filled = await ideation("post", "ideas", full());
    expect(filled.status, filled.text).toBe(201);
    ideaIds.push(filled.body.id);
    expect(await ideaRow(filled.body.id)).toMatchObject({ ...full(), status: "DRAFT", createdBy: root.id });

    const empty = await ideation("post", "ideas", cleared());
    expect(empty.status, empty.text).toBe(201);
    ideaIds.push(empty.body.id);
    expect(await ideaRow(empty.body.id)).toMatchObject({ ...clearedRow(), assignedIdeatorId: root.id });
  });

  it("a changed idea: every field, every field cleared, one field", async () => {
    const idea = await newIdea();
    const change = async (body: object) => {
      const res = await ideation("patch", `ideas/${idea.id}`, body);
      expect(res.status, res.text).toBe(200);
      return ideaRow(idea.id);
    };
    expect(await change(full())).toMatchObject(full());
    expect(await change({ hook: "" })).toMatchObject({ ...full(), hook: null });
    expect(await change(cleared())).toMatchObject({ ...clearedRow(), assignedIdeatorId: null });
  });

  it("a reference added later", async () => {
    const idea = await newIdea();
    const link = { type: "INSTAGRAM", title: "Sample", url: "https://instagram.com/reel/1", notes: "Like this" };
    const note = { type: "INSTAGRAM", title: "", url: "", notes: "Only a note" };
    for (const body of [link, note]) {
      const res = await ideation("post", `ideas/${idea.id}/references`, body);
      expect(res.status, res.text).toBe(201);
      expect((await referencesOf(idea.id)).find((r) => r.id === res.body.id)).toMatchObject(body);
    }
  });

  it("a review with and without a comment", async () => {
    const sentBack = await newIdea({ status: "SUBMITTED_FOR_REVIEW" });
    const first = await ideation("post", `ideas/${sentBack.id}/review`, { action: "CHANGES_REQUESTED", comment: "Stronger hook" });
    expect(first.status, first.text).toBe(200);
    expect(await ideaRow(sentBack.id)).toMatchObject({ status: "CHANGES_REQUESTED", reviewerComments: "Stronger hook" });

    const approved = await newIdea({ status: "SUBMITTED_FOR_REVIEW" });
    const second = await ideation("post", `ideas/${approved.id}/review`, { action: "APPROVED", comment: "" });
    expect(second.status, second.text).toBe(200);
    taskIds.push(second.body.linkedTaskId);
    expect(await ideaRow(approved.id)).toMatchObject({ status: "READY_FOR_PRODUCTION", reviewerComments: null, approvedBy: root.id });
  });
});
