// Delivery Truth: exact figures, alerts and rows, so the queries behind them can change without the numbers moving.
// "pin:" tests hold today's behaviour. "new:" tests hold what the narrow queries added.
// The clock is set to a day in 2098, so every row of the month under test comes from this file.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  clientsTable,
  contentIdeasTable,
  contentPostsTable,
  ideaReferencesTable,
  monthlyContentPlansTable,
  monthlyDeliverySnapshotsTable,
  projectsTable,
  tasksTable,
  usersTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { computeDeliveryTruth } from "../../artifacts/api-server/src/routes/deliveryTruth";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

const MONTH = "2098-06";
const NOW = new Date("2098-06-15T06:00:00Z"); // 15 June 2098, 11:30 IST

type Truth = Awaited<ReturnType<typeof computeDeliveryTruth>>;
type Params = Parameters<typeof computeDeliveryTruth>[0];

async function truthAt(now: Date, params: Params): Promise<Truth> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    return await computeDeliveryTruth(params);
  } finally {
    vi.useRealTimers();
  }
}
const truth = (params: Params = {}) => truthAt(NOW, { month: MONTH, ...params });

let root: SeededUser;
let reportsOnly: SeededUser;
let agencyBefore: Truth;
const userIds: string[] = [];
const clientIds: string[] = [];
const projectIds: string[] = [];
const taskIds: string[] = [];
const outboxIds: string[] = [];
const postIds: string[] = [];

/** Row id by a short label, so the expectations below can be read. */
const ids: Record<string, string> = {};

async function person(label: string) {
  const [row] = await db
    .insert(usersTable)
    .values({ name: label, email: `dt-${crypto.randomUUID()}@agencyos.test`, password: "x", systemRole: "EMPLOYEE" })
    .returning({ id: usersTable.id });
  userIds.push(row.id);
  ids[label] = row.id;
}
async function client(label: string, values: Partial<typeof clientsTable.$inferInsert> = {}) {
  const [row] = await db.insert(clientsTable).values({ companyName: label, ...values }).returning({ id: clientsTable.id });
  clientIds.push(row.id);
  ids[label] = row.id;
}
async function project(label: string, clientLabel: string | null, values: Partial<typeof projectsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(projectsTable)
    .values({ name: label, status: "IN_PROGRESS", clientId: clientLabel ? ids[clientLabel] : null, ...values })
    .returning({ id: projectsTable.id });
  projectIds.push(row.id);
  ids[label] = row.id;
}
async function task(label: string, projectLabel: string | null, values: Partial<typeof tasksTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasksTable)
    .values({ title: label, projectId: projectLabel ? ids[projectLabel] : null, ...values })
    .returning({ id: tasksTable.id });
  taskIds.push(row.id);
  ids[label] = row.id;
}
async function post(label: string, clientLabel: string | null, values: Partial<typeof contentPostsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(contentPostsTable)
    .values({ title: label, clientId: clientLabel ? ids[clientLabel] : null, ...values })
    .returning({ id: contentPostsTable.id });
  postIds.push(row.id);
  ids[label] = row.id;
}
async function idea(label: string, clientLabel: string, refs: number, values: Partial<typeof contentIdeasTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(contentIdeasTable)
    .values({ title: label, clientId: ids[clientLabel], month: MONTH, ...values })
    .returning({ id: contentIdeasTable.id });
  ids[label] = row.id;
  for (let i = 0; i < refs; i++) await db.insert(ideaReferencesTable).values({ ideaId: row.id, url: "https://example.test/ref" });
}

const LIVE = { publishedUrl: "https://example.test/live", publicationProofUrl: "https://example.test/proof" };

beforeAll(async () => {
  root = await createRoot();
  reportsOnly = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["reports"], name: "No Clients" });
  userIds.push(root.id, reportsOnly.id);
  for (const p of ["Owner", "Assignee", "Editor", "Designer", "Publish Person", "Approver", "Ideator", "Review Person"]) await person(p);

  agencyBefore = await truth();

  await client("Alpha", { deliverableQuotas: [{ type: "REEL", label: "Reels", monthlyQuota: 99 }] });
  await client("Beta", {
    deliverableQuotas: [
      { type: "REEL", label: "Reels", monthlyQuota: 4 },
      { type: "AD", label: "Ads", monthlyQuota: 0 },
    ],
  });
  await client("Paused", { status: "PAUSED" });
  await client("Deleted", { deletedAt: new Date() });
  await db.insert(monthlyContentPlansTable).values([
    { clientId: ids.Alpha, month: MONTH, targets: { REEL: 10, STORY: "2", AD: null } as any },
    { clientId: ids.Alpha, month: "2098-07", targets: { REEL: 50 } },
    { clientId: ids.Paused, month: MONTH, targets: { REEL: 7 } },
    { clientId: ids.Deleted, month: MONTH, targets: { REEL: 1 } },
  ]);

  await idea("i-draft", "Alpha", 2, { status: "DRAFT", assignedIdeatorId: ids.Ideator });
  await idea("i-changes", "Alpha", 0, { status: "CHANGES_REQUESTED", assignedIdeatorId: ids.Ideator, proposedDate: "2098-06-21" });
  await idea("i-submitted", "Alpha", 1, { status: "SUBMITTED_FOR_REVIEW", reviewerId: ids["Review Person"], proposedDate: "2098-06-22" });
  await idea("i-under", "Alpha", 1, { status: "UNDER_REVIEW" });
  await idea("i-resub", "Alpha", 0, { status: "RESUBMITTED", reviewerId: ids["Review Person"] });
  await idea("i-approved", "Alpha", 1, { status: "APPROVED" });
  await idea("i-july", "Alpha", 0, { status: "DRAFT", month: "2098-07" });
  await idea("i-beta", "Beta", 1, { status: "DRAFT" });
  await idea("i-paused", "Paused", 1, { status: "DRAFT" });
  await idea("i-deleted", "Deleted", 0, { status: "DRAFT" });

  await post("upload", "Alpha", {
    status: "APPROVED", internalApprovalStatus: "APPROVED", scheduledAt: "2098-06-20",
    editorId: ids.Editor, designerId: ids.Designer, assigneeId: ids.Assignee,
  });
  await post("await", "Alpha", {
    approvalStatus: "APPROVED", finalUploadStatus: "UPLOADED", publishingStatus: "ASSIGNED", scheduledAt: "2098-06-10",
    assigneeId: ids.Assignee, currentOwnerId: ids.Owner,
  });
  // A date with a time sorts after the bare last day of the 72-hour window, so it is not "approaching".
  await post("sched", "Alpha", {
    finalUploadStatus: "UPLOADED", publishingStatus: "SCHEDULED", scheduledAt: "2098-06-18T10:00", contentType: "REEL",
    publisherId: ids["Publish Person"],
  });
  await post("nolink", "Alpha", {
    title: null, contentType: null, format: "STORY", internalApprovalStatus: "APPROVED", finalUploadStatus: "UPLOADED",
    publishingStatus: "PUBLISHED", verificationStatus: "SYSTEM_VERIFIED", publishedUrl: LIVE.publishedUrl,
    scheduledAt: "2098-06-05", assigneeId: ids.Assignee, ideaId: ids["i-approved"],
  });
  await post("posted", "Alpha", {
    ...LIVE, status: "POSTED", contentType: null, approvalStatus: null, internalApprovalStatus: null, scheduledAt: "2098-06-05",
    approverId: ids.Approver, currentOwnerId: ids.Owner,
  });
  await post("review", "Alpha", { status: "IN_REVIEW", clientApprovalStatus: "PENDING", needsRevision: "true", scheduledAt: "2098-06-14" });
  await post("today", "Alpha", {
    status: null, finalUploadStatus: null, publishingStatus: null, verificationStatus: null, clientApprovalStatus: null,
    needsRevision: "true", scheduledAt: "2098-06-15", designerId: ids.Designer,
  });
  await post("limit", "Alpha", { scheduledAt: "2098-06-18", currentOwnerId: ids.Owner, needsRevision: null });
  await post("after", "Alpha", { scheduledAt: "2098-06-19" });
  await post("cancelled", "Alpha", {
    status: "CANCELLED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", publishingStatus: "PUBLISHED",
    verificationStatus: "SYSTEM_VERIFIED", clientApprovalStatus: "PENDING", scheduledAt: "2098-06-15",
  });
  await post("month-only", "Alpha", { scheduledAt: MONTH });
  // Undated posts belong to the IST month they were published in.
  await post("first", "Alpha", {
    ...LIVE, status: "COMPLETED", verificationStatus: "SYSTEM_VERIFIED", publishedAt: new Date("2098-05-31T18:30:00.000Z"),
  });
  await post("last", "Alpha", { ...LIVE, status: "PUBLISHED", publishedAt: new Date("2098-06-30T18:29:59.999Z") });
  await post("blank", "Alpha", { status: "PUBLISHED", scheduledAt: "", publishedAt: new Date("2098-06-10T10:00:00Z") });
  await post("x-may", "Alpha", { status: "PUBLISHED", publishedAt: new Date("2098-05-31T18:29:59.999Z") });
  await post("x-july", "Alpha", { status: "PUBLISHED", publishedAt: new Date("2098-06-30T18:30:00.000Z") });
  await post("x-undated", "Alpha");
  await post("x-dated-july", "Alpha", { status: "PUBLISHED", scheduledAt: "2098-07-01", publishedAt: new Date("2098-06-10T10:00:00Z") });
  await post("x-dated-may", "Alpha", { status: "PUBLISHED", scheduledAt: "2098-05-30", publishedAt: new Date("2098-06-10T10:00:00Z") });

  await post("beta-1", "Beta", { ...LIVE, status: "PUBLISHED", scheduledAt: "2098-06-16" });
  await post("beta-2", "Beta", { ...LIVE, status: "PUBLISHED", scheduledAt: "2098-06-16" });
  await post("paused-post", "Paused", { clientApprovalStatus: "PENDING", scheduledAt: "2098-06-20" });
  await post("deleted-post", "Deleted", { clientApprovalStatus: "PENDING", scheduledAt: "2098-06-20" });
  await post("no-client-post", null, { clientApprovalStatus: "PENDING", scheduledAt: "2098-06-20" });

  await project("A1", "Alpha");
  await project("A2", "Alpha", { status: null });
  await project("A3", "Alpha", { status: "COMPLETED" });
  await project("A4", "Alpha", { deletedAt: new Date() });
  await project("B1", "Beta");
  await project("D1", "Deleted");
  await project("N1", null);

  const old = new Date("2098-06-01T10:00:00Z");
  await task("late", "A1", { dueDate: new Date("2098-06-14T18:29:59.999Z"), assigneeId: ids.Assignee }); // last moment of 14 June IST
  await task("due-today", "A1", { dueDate: new Date("2098-06-14T18:30:00.000Z") }); // 00:00 IST on the 15th
  await task("null-status", "A2", { status: null, dueDate: new Date("2098-05-31T18:30:00.000Z") });
  await task("blocked-late", "A3", { status: "BLOCKED", dueDate: old, assigneeId: ids.Assignee });
  await task("blocked", "A1", { status: "BLOCKED" });
  await task("t-done", "A1", { status: "DONE", dueDate: old });
  await task("t-completed", "A1", { status: "COMPLETED", dueDate: old });
  await task("t-cancelled", "A1", { status: "CANCELLED", dueDate: old });
  await task("t-deleted", "A1", { status: "BLOCKED", dueDate: old, deletedAt: new Date() });
  await task("deleted-project", "A4", { status: "BLOCKED", dueDate: old });
  await task("loose", null, { status: "BLOCKED", dueDate: old });
  await task("d-task", "D1", { dueDate: old });
  await task("b-task", "B1");

  for (const [label, status, lastError] of [["fail-1", "FAILED", "Mail server said no"], ["fail-2", "FAILED", null], ["waiting", "PENDING", null]] as const) {
    const [row] = await db
      .insert(workflowOutboxTable)
      .values({ eventType: `dt.${label}`, entityType: "CONTENT", entityId: `entity-${label}`, status, lastError })
      .returning({ id: workflowOutboxTable.id });
    outboxIds.push(row.id);
    ids[label] = row.id;
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db
    .delete(monthlyDeliverySnapshotsTable)
    .where(and(eq(monthlyDeliverySnapshotsTable.month, MONTH), isNull(monthlyDeliverySnapshotsTable.clientId)));
  if (outboxIds.length) await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.id, outboxIds));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds));
  // Plans, ideas, references and client snapshots go with their client.
  if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
  if (userIds.length) await db.delete(usersTable).where(inArray(usersTable.id, userIds));
});

// ---- Expected values ----

const ALERT_TEXT = {
  APPROVED_AWAITING_UPLOAD: ["att-upload", "HIGH", "Approved creative is awaiting final asset upload.", "CONTENT", "/content"],
  UPLOADED_AWAITING_PUBLISH: ["att-pub", "HIGH", "Final asset uploaded; awaiting publication & live link.", "CONTENT", "/content"],
  MISSING_PUBLICATION_LINKS: ["att-link", "CRITICAL", "Marked published but missing live URL or screenshot proof.", "CONTENT", "/content"],
  CLIENT_APPROVALS_PENDING: ["att-client", "MEDIUM", "Awaiting client approval decision.", "CONTENT", "/content"],
  OVERDUE_REVISIONS: ["att-rev", "CRITICAL", "Revision requested and past scheduled date.", "CONTENT", "/content"],
  DEADLINES_APPROACHING: ["att-due", "MEDIUM", "", "CONTENT", "/content"],
  MISSING_REFERENCES: ["att-ref", "MEDIUM", "Ideation entry has no references attached.", "IDEATION", "/ideation"],
  PENDING_IDEATION_APPROVAL: ["att-idea-app", "HIGH", "Ideation submitted and awaiting reviewer approval.", "IDEATION", "/ideation"],
  UNASSIGNED_TASKS: ["att-unassigned", "MEDIUM", "Active task has no assigned owner.", "TASK", "/tasks"],
} as const;

function alert(category: keyof typeof ALERT_TEXT, label: string, title: string, responsibleName: string, dueDate: string | null) {
  const [prefix, severity, text, entityType, actionUrl] = ALERT_TEXT[category];
  const subtitle = category === "DEADLINES_APPROACHING" ? `Scheduled within 72 hours (${dueDate}) and not yet published.` : text;
  return { id: `${prefix}-${ids[label]}`, category, severity, title, subtitle, entityType, entityId: ids[label], actionUrl, responsibleName, dueDate };
}
const failure = (label: string, subtitle: string) => ({
  id: `att-fail-${ids[label]}`, category: "FAILED_WORKFLOW_OPERATIONS", severity: "CRITICAL", title: `Workflow Failure: dt.${label}`, subtitle,
  entityType: "CONTENT", entityId: `entity-${label}`, actionUrl: "/approvals", responsibleName: "Operations", dueDate: null,
});

const alphaAlerts = () => [
  alert("APPROVED_AWAITING_UPLOAD", "upload", "Alpha — upload", "Editor", "2098-06-20"),
  alert("UPLOADED_AWAITING_PUBLISH", "await", "Alpha — await", "Publisher", "2098-06-10"),
  alert("UPLOADED_AWAITING_PUBLISH", "sched", "Alpha — sched", "Publish Person", "2098-06-18T10:00"),
  alert("MISSING_PUBLICATION_LINKS", "nolink", "Alpha — Untitled", "Assignee", "2098-06-05"),
  alert("MISSING_PUBLICATION_LINKS", "blank", "Alpha — blank", "Unassigned", ""),
  alert("CLIENT_APPROVALS_PENDING", "review", "Alpha — review", "Unassigned", "2098-06-14"),
  alert("OVERDUE_REVISIONS", "review", "Alpha — review", "Unassigned", "2098-06-14"),
  alert("DEADLINES_APPROACHING", "today", "Alpha — today", "Unassigned", "2098-06-15"),
  alert("DEADLINES_APPROACHING", "limit", "Alpha — limit", "Owner", "2098-06-18"),
  alert("MISSING_REFERENCES", "i-changes", "Alpha — i-changes", "Ideator", "2098-06-21"),
  alert("MISSING_REFERENCES", "i-resub", "Alpha — i-resub", "Unassigned", null),
  alert("PENDING_IDEATION_APPROVAL", "i-submitted", "Alpha — i-submitted", "Review Person", "2098-06-22"),
  alert("PENDING_IDEATION_APPROVAL", "i-under", "Alpha — i-under", "Reviewer", null),
  alert("PENDING_IDEATION_APPROVAL", "i-resub", "Alpha — i-resub", "Review Person", null),
  alert("UNASSIGNED_TASKS", "due-today", "due-today", "Unassigned", "2098-06-15"),
  alert("UNASSIGNED_TASKS", "null-status", "null-status", "Unassigned", "2098-06-01"),
  alert("UNASSIGNED_TASKS", "blocked", "blocked", "Unassigned", null),
];
const otherClientAlerts = () => [
  alert("CLIENT_APPROVALS_PENDING", "paused-post", "Paused — paused-post", "Unassigned", "2098-06-20"),
  alert("CLIENT_APPROVALS_PENDING", "deleted-post", "Client — deleted-post", "Unassigned", "2098-06-20"),
  alert("MISSING_REFERENCES", "i-deleted", "Client — i-deleted", "Unassigned", null),
  alert("UNASSIGNED_TASKS", "d-task", "d-task", "Unassigned", "2098-06-01"),
  alert("UNASSIGNED_TASKS", "b-task", "b-task", "Unassigned", null),
];

const NEXT = {
  create: "Editor/Designer must complete creative and submit for review.",
  upload: "Upload final approved asset.",
  publish: "Publisher must publish the approved asset and submit the live link.",
  verify: "Verify live URL and publication proof.",
  done: "Completed & verified.",
};
/** The row of a post with nothing done yet; each expected row says only what differs. */
function deliverable(label: string, clientLabel: string | null, clientName: string, dueDate: string | null, differs: Record<string, unknown> = {}) {
  return {
    id: ids[label], title: label, clientId: clientLabel ? ids[clientLabel] : null, clientName, contentType: "POST",
    ideationStatus: "Direct", creativeStatus: "PENDING", finalFileStatus: "Pending", publishingStatus: "NOT_ASSIGNED",
    liveUrlStatus: "Missing", liveUrl: null, verificationStatus: "UNVERIFIED", nextAction: NEXT.create, responsibleName: "Unassigned",
    dueDate, ...differs,
  };
}
const publishedRow = { publishingStatus: "Published", liveUrlStatus: "Available", liveUrl: LIVE.publishedUrl, nextAction: NEXT.verify };
const alphaDeliverables = () => [
  deliverable("upload", "Alpha", "Alpha", "2098-06-20", { creativeStatus: "Approved", nextAction: NEXT.upload, responsibleName: "Editor" }),
  deliverable("await", "Alpha", "Alpha", "2098-06-10", {
    creativeStatus: "Approved", finalFileStatus: "Uploaded", publishingStatus: "ASSIGNED", nextAction: NEXT.publish, responsibleName: "Assignee",
  }),
  deliverable("sched", "Alpha", "Alpha", "2098-06-18T10:00", {
    contentType: "REEL", finalFileStatus: "Uploaded", publishingStatus: "SCHEDULED", nextAction: NEXT.publish, responsibleName: "Publish Person",
  }),
  deliverable("nolink", "Alpha", "Alpha", "2098-06-05", {
    ...publishedRow, title: "Untitled Deliverable", contentType: "STORY", ideationStatus: "Approved", creativeStatus: "Approved",
    finalFileStatus: "Uploaded", verificationStatus: "SYSTEM_VERIFIED", nextAction: NEXT.done, responsibleName: "Assignee",
  }),
  deliverable("posted", "Alpha", "Alpha", "2098-06-05", { ...publishedRow, creativeStatus: "Pending", responsibleName: "Approver" }),
  deliverable("review", "Alpha", "Alpha", "2098-06-14"),
  deliverable("today", "Alpha", "Alpha", "2098-06-15", { publishingStatus: "Pending", responsibleName: "Designer" }),
  deliverable("limit", "Alpha", "Alpha", "2098-06-18", { responsibleName: "Owner" }),
  deliverable("after", "Alpha", "Alpha", "2098-06-19"),
  deliverable("month-only", "Alpha", "Alpha", MONTH),
  deliverable("first", "Alpha", "Alpha", null, { ...publishedRow, verificationStatus: "SYSTEM_VERIFIED", nextAction: NEXT.done }),
  deliverable("last", "Alpha", "Alpha", null, publishedRow),
  deliverable("blank", "Alpha", "Alpha", null, { publishingStatus: "Published", nextAction: NEXT.verify }),
];
const betaDeliverables = () => [
  deliverable("beta-1", "Beta", "Beta", "2098-06-16", publishedRow),
  deliverable("beta-2", "Beta", "Beta", "2098-06-16", publishedRow),
];

const alphaDelivery = () => ({
  clientId: ids.Alpha, clientName: "Alpha", planned: 12, ideated: 6, approved: 3, uploaded: 3, scheduled: 1, published: 5, verified: 2,
  cancelled: 1, remaining: 7, deliveryPct: 42, atRisk: true,
});
const betaDelivery = () => ({
  clientId: ids.Beta, clientName: "Beta", planned: 4, ideated: 1, approved: 0, uploaded: 0, scheduled: 0, published: 2, verified: 0,
  cancelled: 0, remaining: 2, deliveryPct: 50, atRisk: false,
});
const alphaKpis = {
  activeClients: 1, activeProjects: 2, totalPlanned: 12, approvedContent: 3, pendingIdeation: 2, pendingReviews: 4,
  approvedAwaitingUpload: 1, uploadedAwaitingPublish: 2, scheduledOverdue: 3, publishedAndVerified: 2, overdueTasks: 3, blockedWork: 2,
};
const zeroKpis = Object.fromEntries(Object.keys(alphaKpis).map((k) => [k, 0]));

const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
const byClient = <T extends { clientId: string }>(rows: T[]) => [...rows].sort((a, b) => (a.clientId < b.clientId ? -1 : 1));

function expectAlpha(data: Truth) {
  expect(Object.keys(data)).toEqual(["month", "kpis", "alerts", "clientDeliveries", "deliverables"]);
  expect(data.month).toBe(MONTH);
  expect(data.kpis).toEqual(alphaKpis);
  expect(byId(data.alerts)).toEqual(byId(alphaAlerts()));
  expect(data.clientDeliveries).toEqual([alphaDelivery()]);
  expect(byId(data.deliverables)).toEqual(byId(alphaDeliverables()));
}

describe("Delivery Truth figures", () => {
  it("pin: one client gives every KPI, alert, commitment row and deliverable", async () => {
    expectAlpha(await truth({ clientId: ids.Alpha }));
  });

  it("pin: a viewer limited to that client gets the same figures, with and without choosing it", async () => {
    expectAlpha(await truth({ visibleClientIds: [ids.Alpha] }));
    expectAlpha(await truth({ visibleClientIds: [ids.Alpha], clientId: ids.Alpha }));
  });

  it("pin: a client without a plan takes its quota for the row and its posts for the total", async () => {
    const data = await truth({ clientId: ids.Beta });
    expect(data.kpis).toEqual({ ...zeroKpis, activeClients: 1, activeProjects: 1, totalPlanned: 2, pendingIdeation: 1 });
    expect(data.clientDeliveries).toEqual([betaDelivery()]);
    expect(byId(data.deliverables)).toEqual(byId(betaDeliverables()));
    expect(data.alerts).toEqual([alert("UNASSIGNED_TASKS", "b-task", "b-task", "Unassigned", null)]);
  });

  it("pin: a deleted client still counts its posts, ideas, plan, project and tasks, without a name or a row", async () => {
    const data = await truth({ clientId: ids.Deleted });
    expect(data.kpis).toEqual({ ...zeroKpis, activeProjects: 1, totalPlanned: 1, pendingIdeation: 1, overdueTasks: 1 });
    expect(data.clientDeliveries).toEqual([]);
    expect(data.deliverables).toEqual([deliverable("deleted-post", "Deleted", "Client", "2098-06-20")]);
  });

  it("pin: several visible clients, one paused and one deleted", async () => {
    const data = await truth({ visibleClientIds: [ids.Beta, ids.Paused, ids.Deleted] });
    expect(data.kpis).toEqual({ ...zeroKpis, activeClients: 1, activeProjects: 2, totalPlanned: 8, pendingIdeation: 3, overdueTasks: 1 });
    expect(byId(data.alerts)).toEqual(byId(otherClientAlerts()));
    expect(data.clientDeliveries).toEqual([betaDelivery()]);
    expect(byId(data.deliverables)).toEqual(
      byId([
        ...betaDeliverables(),
        deliverable("paused-post", "Paused", "Paused", "2098-06-20"),
        deliverable("deleted-post", "Deleted", "Client", "2098-06-20"),
      ]),
    );
  });

  it("pin: no visible client, or a chosen client outside the visible ones, gives zeros", async () => {
    const empty = { month: MONTH, kpis: zeroKpis, alerts: [], clientDeliveries: [], deliverables: [] };
    expect(await truth({ visibleClientIds: [] })).toEqual(empty);
    expect(await truth({ visibleClientIds: [], clientId: ids.Alpha })).toEqual(empty);
    expect(await truth({ visibleClientIds: [ids.Beta], clientId: ids.Alpha })).toEqual(empty);
  });

  it("pin: the agency-wide view adds work without a client or project, deleted clients and workflow failures", async () => {
    const data = await truth();
    const change = Object.fromEntries(
      Object.entries(data.kpis).map(([k, v]) => [k, v - agencyBefore.kpis[k as keyof Truth["kpis"]]]),
    );
    expect(change).toEqual({
      ...alphaKpis, activeClients: 2, activeProjects: 5, totalPlanned: 20, pendingIdeation: 5, overdueTasks: 6, blockedWork: 4,
    });

    const known = new Set(agencyBefore.alerts.map((a) => a.id));
    expect(data.alerts.filter((a) => known.has(a.id))).toHaveLength(known.size);
    expect(byId(data.alerts.filter((a) => !known.has(a.id)))).toEqual(
      byId([
        ...alphaAlerts(),
        ...otherClientAlerts(),
        alert("CLIENT_APPROVALS_PENDING", "no-client-post", "Client — no-client-post", "Unassigned", "2098-06-20"),
        alert("UNASSIGNED_TASKS", "deleted-project", "deleted-project", "Unassigned", "2098-06-01"),
        alert("UNASSIGNED_TASKS", "loose", "loose", "Unassigned", "2098-06-01"),
        failure("fail-1", "Mail server said no"),
        failure("fail-2", "Downstream workflow operation failed."),
      ]),
    );

    const mine = data.clientDeliveries.filter((c) => clientIds.includes(c.clientId));
    expect(byClient(mine)).toEqual(byClient([alphaDelivery(), betaDelivery()]));
    expect(data.clientDeliveries).toHaveLength(agencyBefore.clientDeliveries.length + 2);
    expect(byId(data.deliverables)).toEqual(
      byId([
        ...agencyBefore.deliverables,
        ...alphaDeliverables(),
        ...betaDeliverables(),
        deliverable("paused-post", "Paused", "Paused", "2098-06-20"),
        deliverable("deleted-post", "Deleted", "Client", "2098-06-20"),
        deliverable("no-client-post", null, "Client", "2098-06-20"),
      ]),
    );
  });

  it("pin: a missing or malformed month is the current IST month, and a malformed client id is ignored", async () => {
    const midnight = new Date("2098-05-31T18:30:00.000Z"); // 00:00 IST on 1 June
    expect((await truthAt(midnight, { clientId: ids.Alpha })).month).toBe(MONTH);
    expect((await truthAt(new Date(midnight.getTime() - 1), { clientId: ids.Alpha })).month).toBe("2098-05");
    expectAlpha(await truth({ month: "2098-6", clientId: ids.Alpha }));
    const [all, badClient] = [await truth(), await truth({ clientId: "not-a-client" })];
    expect(badClient).toEqual(all);
  });

  it("pin: posts of the months around it land there and nowhere else", async () => {
    const titles = async (month: string) => (await truth({ month, clientId: ids.Alpha })).deliverables.map((d) => d.title).sort();
    expect(await titles("2098-05")).toEqual(["x-dated-may", "x-may"]);
    expect(await titles("2098-07")).toEqual(["x-dated-july", "x-july"]);
  });
});

describe("Delivery Truth over HTTP", () => {
  it("pin: the frozen snapshot equals the dashboard, for one client and agency-wide", async () => {
    for (const clientId of [ids.Alpha, undefined]) {
      const query = `month=${MONTH}${clientId ? `&clientId=${clientId}` : ""}`;
      const live = await request(app).get(`/api/delivery-truth/dashboard?${query}`).set(bearer(root.token));
      expect(live.status).toBe(200);
      const frozen = await request(app)
        .post("/api/delivery-truth/snapshots")
        .set(bearer(root.token))
        .set(API_ORIGIN_HEADERS)
        .send({ month: MONTH, clientId });
      expect(frozen.status).toBe(201);
      expect(frozen.body.clientId).toBe(clientId ?? null);
      expect(frozen.body.snapshotJson).toEqual(live.body);
      expect(live.body.deliverables.length).toBeGreaterThanOrEqual(13);
    }
  });

  it("pin: an account without clients gets zeros, not an error", async () => {
    const res = await request(app).get(`/api/delivery-truth/dashboard?month=${MONTH}`).set(bearer(reportsOnly.token));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ month: MONTH, kpis: zeroKpis, alerts: [], clientDeliveries: [], deliverables: [] });
  });
});

describe("Delivery Truth queries", () => {
  /** Runs the report and records every statement sent to the pool, and how many were running at once. */
  async function record(params: Params) {
    const original = pool.query.bind(pool) as (...args: any[]) => Promise<any>;
    const statements: string[] = [];
    let running = 0;
    let most = 0;
    vi.spyOn(pool, "query").mockImplementation((async (...args: any[]) => {
      statements.push(typeof args[0] === "string" ? args[0] : args[0].text);
      most = Math.max(most, ++running);
      try {
        return await original(...args);
      } finally {
        running--;
      }
    }) as any);
    const data = await truth(params);
    vi.restoreAllMocks();
    return { data, statements, most };
  }

  it("new: ten queries agency-wide, at most five at once, and none reads scripts, media or activity timelines", async () => {
    const { data, statements, most } = await record({});
    expect(data.deliverables.length).toBeGreaterThan(0);
    expect(statements).toHaveLength(10);
    expect(most).toBeLessThanOrEqual(5);
    for (const heavy of ["script", "media_files", "custom_properties", "comments", "activity_timeline", "brand_kit", "description", "payload"]) {
      expect(statements.join("\n")).not.toContain(heavy);
    }
  });

  it("new: a client view skips the workflow failures, and a month without ideas skips the references", async () => {
    const one = await record({ clientId: ids.Alpha });
    expect(one.statements).toHaveLength(9);
    expect(one.statements.join("\n")).not.toContain("workflow_outbox");
    const limited = await record({ visibleClientIds: [ids.Alpha] });
    expect(limited.statements.join("\n")).not.toContain("workflow_outbox");
    const noIdeas = await record({ clientId: ids.Alpha, month: "2098-05" });
    expect(noIdeas.statements).toHaveLength(8);
    expect(noIdeas.statements.join("\n")).not.toContain("idea_references");
  });

  it("new: posts, ideas, tasks and clients come in the order they were created, then by id", async () => {
    const at = (day: number) => new Date(Date.UTC(2020, 0, day));
    // Inserted newest first; the last two share one creation time.
    const createdAt = [at(3), at(2), at(1), at(1)];
    const suffix = crypto.randomUUID().slice(8);
    const rowIds = [3, 2, 1, 0].map((n) => `0000000${n}${suffix}`);
    const expected = [...rowIds].reverse();
    await client("Order", { createdAt: at(1) });
    await project("O1", "Order");
    for (const [i, id] of rowIds.entries()) {
      await post(`order-post-${i}`, "Order", { id, createdAt: createdAt[i], scheduledAt: "2098-06-20", clientApprovalStatus: "PENDING" });
      await idea(`order-idea-${i}`, "Order", 0, { id, createdAt: createdAt[i], status: "APPROVED" });
      await task(`order-task-${i}`, "O1", { id, createdAt: createdAt[i] });
    }
    await client("Order Later", { createdAt: at(3) });
    await client("Order Sooner", { createdAt: at(2) });

    const data = await truth({ visibleClientIds: [ids["Order Later"], ids["Order Sooner"], ids.Order] });
    expect(data.deliverables.map((d) => d.id)).toEqual(expected);
    expect(data.alerts.map((a) => [a.category, a.entityId])).toEqual([
      ...expected.map((id) => ["CLIENT_APPROVALS_PENDING", id]),
      ...expected.map((id) => ["MISSING_REFERENCES", id]),
      ...expected.map((id) => ["UNASSIGNED_TASKS", id]),
    ]);
    expect(data.clientDeliveries.map((c) => c.clientName)).toEqual(["Order", "Order Sooner", "Order Later"]);
  });
});
