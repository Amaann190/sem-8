// User-level bugs in the day-to-day work screens: tasks, projects, meetings, attachments, workload.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { fileAttachmentsTable, meetings, projectsTable, tasksTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
});

let root: SeededUser;
let organizer: SeededUser;
let invitee: SeededUser;
let worker: SeededUser;
let helper: SeededUser;
let outsider: SeededUser;
const projectIds: string[] = [];
const taskIds: string[] = [];
const meetingIds: string[] = [];

beforeAll(async () => {
  root = await createRoot();
  organizer = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["meetings"], name: "Viva Organizer" });
  invitee = await createUser({ systemRole: "EMPLOYEE", allowedModules: [], name: "Viva Invitee" });
  worker = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["tasks", "projects"], name: "Viva Worker" });
  helper = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["tasks"], name: "Viva Helper" });
  outsider = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["tasks"], name: "Viva Outsider" });
});

afterAll(async () => {
  if (taskIds.length) {
    await db.delete(fileAttachmentsTable).where(inArray(fileAttachmentsTable.entityId, taskIds));
    await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  }
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
  if (meetingIds.length) await db.delete(meetings).where(inArray(meetings.id, meetingIds));
  const users = [root, organizer, invitee, worker, helper, outsider].filter(Boolean).map((u) => u.id);
  await db.delete(usersTable).where(inArray(usersTable.id, users)).catch(() => {});
});

async function newTask(values: Record<string, unknown> = {}) {
  const [task] = await db.insert(tasksTable).values({
    title: "Viva task", status: "IN_PROGRESS", approvalStatus: "APPROVED", assigneeId: worker.id, ...values,
  } as any).returning();
  taskIds.push(task.id);
  return task;
}

describe("meetings", () => {
  const body = () => ({
    title: "Viva review",
    startTime: "2031-03-10T04:30:00.000Z", // 10:00 IST
    endTime: "2031-03-10T05:30:00.000Z",
  });
  let meetingId = "";

  it("prints the meeting time in IST", async () => {
    const spy = vi.spyOn(NotificationService, "createNotificationsForUsers");
    const res = await as(organizer).post("/api/meetings", body());
    expect(res.status).toBe(201);
    meetingId = res.body.id;
    meetingIds.push(meetingId);
    const messages = spy.mock.calls.map((call) => String((call[1] as any).message)).join("\n");
    expect(messages).toMatch(/10:00\sAM IST/);
    spy.mockRestore();
  });

  it("keeps the organizer when someone else edits the meeting", async () => {
    const res = await as(root).put(`/api/meetings/${meetingId}`, { ...body(), attendeeUserIds: [organizer.id, invitee.id] });
    expect(res.status).toBe(200);
    const detail = await as(root).get(`/api/meetings/${meetingId}`);
    const statuses = Object.fromEntries(detail.body.attendees.map((a: any) => [a.userId ?? a.id, a.status]));
    expect(statuses[organizer.id]).toBe("ORGANIZER");
    expect(statuses[invitee.id]).toBe("INVITED");
    expect(statuses[root.id]).toBeUndefined();
  });

  it("lets an invitee without the Meetings section open that meeting, and nobody else", async () => {
    expect((await as(invitee).get(`/api/meetings/${meetingId}`)).status).toBe(200);
    expect((await as(outsider).get(`/api/meetings/${meetingId}`)).status).toBe(403);
    expect((await as(invitee).get("/api/meetings")).status).toBe(403);
    expect((await as(invitee).put(`/api/meetings/${meetingId}`, body())).status).toBe(403);
  });
});

describe("projects", () => {
  it("links notifications to a page that exists and reopens properly", async () => {
    const [project] = await db.insert(projectsTable).values({
      name: "Viva project", status: "COMPLETED", completedAt: new Date(), completionPercentage: 100, assignedTo: helper.id,
    } as any).returning();
    projectIds.push(project.id);

    const refused = await as(helper).patch(`/api/projects/${project.id}`, { status: "IN_PROGRESS" });
    expect(refused.status).toBe(403);

    const spy = vi.spyOn(NotificationService, "createNotification");
    const many = vi.spyOn(NotificationService, "createNotificationsForUsers");
    const res = await as(root).patch(`/api/projects/${project.id}`, { status: "IN_PROGRESS" });
    expect(res.status).toBe(200);
    expect(res.body.completedAt).toBeFalsy();
    const urls = [
      ...spy.mock.calls.map((call) => (call[0] as any).actionUrl),
      ...many.mock.calls.map((call) => (call[1] as any).actionUrl),
    ];
    for (const url of urls) expect(url).not.toMatch(/^\/projects\//);
    spy.mockRestore();
    many.mockRestore();
  });
});

describe("tasks", () => {
  it("only lets assignees reach a task's attachments", async () => {
    const task = await newTask({ coAssignees: [helper.id] });
    const url = `/api/attachments?entityType=task&entityId=${task.id}`;
    expect((await as(worker).get(url)).status).toBe(200);
    expect((await as(helper).get(url)).status).toBe(200);
    expect((await as(outsider).get(url)).status).toBe(403);
    const added = await as(outsider).post("/api/attachments", {
      entityType: "task", entityId: task.id, filename: "x.png", url: "https://example.com/x.png",
    });
    expect(added.status).toBe(403);
  });

  it("shows the assignee why work was sent back, until it is resubmitted", async () => {
    const task = await newTask({ status: "IN_REVIEW", assignmentNote: "Use the new logo", coAssignees: [helper.id] });
    const sent = await as(root).patch(`/api/tasks/${task.id}`, { status: "IN_PROGRESS", rejectionReason: "Logo is stretched" });
    expect(sent.status).toBe(200);
    const mine = async () => (await as(worker).get("/api/tasks")).body.find((t: any) => t.id === task.id);
    let row = await mine();
    expect(row.rejectionReason).toBe("Logo is stretched");
    expect(row.assignmentNote).toBe("Use the new logo");
    expect(row.coAssigneeNames).toEqual(["Viva Helper"]);

    expect((await as(worker).patch(`/api/tasks/${task.id}`, { status: "IN_REVIEW" })).status).toBe(200);
    row = await mine();
    expect(row.rejectionReason).toBeFalsy();
  });

  it("counts shared work and ignores unapproved requests in the workload", async () => {
    const load = async (id: string) =>
      (await as(root).get("/api/workload/summary")).body.employees.find((w: any) => (w.userId ?? w.id) === id);
    const before = await load(helper.id);
    await newTask({ coAssignees: [helper.id], estimatedHours: "4" });
    await newTask({ assigneeId: helper.id, approvalStatus: "PENDING", status: "TODO" });
    const after = await load(helper.id);
    expect(after.activeAssignments - before.activeAssignments).toBe(1);
    expect(after.estimatedHours - before.estimatedHours).toBe(2);
  });
});
