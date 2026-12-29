// GET /api/meetings: the list as it has always been ("pin:"), and its optional date window and pages ("new:").
// The rows are written straight to the database, in 2041, so no other test file's meetings fall between them.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "crypto";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, meetingAttendees, meetings, projectsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

type Row = {
  id: string;
  startTime: string;
  attendees: Array<{ id: string; name: string; email: string; userId: string | null; status: string }>;
} & Record<string, unknown>;

let root: SeededUser;
let withMeetings: SeededUser;
let plain: SeededUser;
let clientId: string;
let goneClientId: string;
let projectId: string;
const ids: Record<string, string> = {};
const mine = () => Object.values(ids);

const get = (u: SeededUser, query = "") => request(app).get(`/api/meetings${query}`).set(bearer(u.token));
const rowsOf = (res: { body: unknown }) => (res.body as Row[]).filter((m) => mine().includes(m.id));
const names = (rows: Row[]) => rows.map((m) => Object.keys(ids).find((k) => ids[k] === m.id));
/** The order of the people inside one meeting is not defined, so it is levelled before two lists are compared. */
const comparable = (rows: Row[]) =>
  rows.map((m) => ({ ...m, attendees: [...m.attendees].sort((a, b) => (a.id < b.id ? -1 : 1)) }));

async function add(name: string, start: string, values: Partial<typeof meetings.$inferInsert> = {}) {
  const startTime = new Date(start);
  const [row] = await db.insert(meetings).values({
    id: crypto.randomUUID(),
    title: `Window ${name}`,
    startTime,
    endTime: new Date(startTime.getTime() + 3_600_000),
    organizerId: root.id,
    createdBy: root.id,
    ...values,
  }).returning({ id: meetings.id });
  ids[name] = row.id;
}

beforeAll(async () => {
  root = await createRoot();
  withMeetings = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["meetings"], name: "Window Employee" });
  plain = await createUser({ systemRole: "EMPLOYEE", allowedModules: [], name: "Window Plain" });
  clientId = await createClient();
  goneClientId = await createClient();
  await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, goneClientId));
  const [project] = await db.insert(projectsTable).values({ name: "Window Project", clientId }).returning({ id: projectsTable.id });
  projectId = project.id;

  // Inserted out of order on purpose.
  await add("dayAfter", "2041-03-11T00:00:00+05:30");
  await add("dayEnd", "2041-03-10T23:59:59.999+05:30", { status: "COMPLETED" });
  await add("dayStart", "2041-03-10T00:00:00+05:30", { clientId, projectId });
  await add("dayBefore", "2041-03-09T23:59:59.999+05:30", { status: "CANCELLED" });
  await add("early", "2041-01-05T10:00:00+05:30", { organizerId: null, createdBy: null });
  await add("removed", "2041-03-10T09:00:00+05:30", { deletedAt: new Date() });
  await add("goneClient", "2041-03-10T10:00:00+05:30", { clientId: goneClientId });
  for (const name of ["sameA", "sameB", "sameC", "sameD", "sameE"]) await add(name, "2041-03-10T12:00:00+05:30");

  await db.insert(meetingAttendees).values([
    { meetingId: ids.dayStart, userId: withMeetings.id, status: "INVITED" },
    { meetingId: ids.dayStart, name: "Outside Person", email: "outside@agencyos.test" },
    { meetingId: ids.dayEnd, status: "DECLINED" },
  ]);
});

afterAll(async () => {
  if (mine().length) await db.delete(meetings).where(inArray(meetings.id, mine()));
  if (projectId) await db.delete(projectsTable).where(eq(projectsTable.id, projectId));
  await db.delete(clientsTable).where(inArray(clientsTable.id, [clientId, goneClientId].filter(Boolean)));
  await db.delete(usersTable).where(inArray(usersTable.id, [root, withMeetings, plain].filter(Boolean).map((u) => u.id)));
});

const SAME = ["sameA", "sameB", "sameC", "sameD", "sameE"];
const SHOWN = ["early", "dayBefore", "dayStart", "removed", ...SAME, "dayEnd", "dayAfter"];
const level = (list: Array<string | undefined>) => list.map((n) => (n && SAME.includes(n) ? "same" : n));

describe("GET /api/meetings without a window", () => {
  it("pin: a manager gets every meeting by start time, cancelled ones and rows marked deleted included, but none of a deleted client", async () => {
    const res = await get(root);
    expect(res.status).toBe(200);
    expect(level(names(rowsOf(res)))).toEqual(level(SHOWN));
    expect(new Set(names(rowsOf(res)))).toEqual(new Set(SHOWN));
    const starts = (res.body as Row[]).map((m) => m.startTime);
    expect(starts).toEqual([...starts].sort());
    expect(res.headers["x-total-count"]).toBeUndefined();
  });

  it("pin: a row carries the meeting, the names behind its ids and its attendees", async () => {
    const rows = rowsOf(await get(root));
    const row = rows.find((m) => m.id === ids.dayStart)!;
    const [client] = await db.select().from(clientsTable).where(eq(clientsTable.id, clientId));
    expect(Object.keys(row).sort()).toEqual([
      "attendees", "clientId", "clientName", "createdAt", "createdBy", "deletedAt", "description", "durationMinutes", "endTime",
      "id", "location", "meetingLink", "organizerId", "organizerName", "projectId", "projectName", "startTime", "status", "title",
      "updatedAt", "updatedBy",
    ]);
    expect(row).toMatchObject({
      title: "Window dayStart", status: "SCHEDULED", startTime: "2041-03-09T18:30:00.000Z", endTime: "2041-03-09T19:30:00.000Z",
      clientId, clientName: client.companyName, projectId, projectName: "Window Project",
      organizerId: root.id, organizerName: "Security Test Root",
    });
    expect(row.attendees).toHaveLength(2);
    expect(row.attendees.find((a) => a.userId)).toMatchObject({
      meetingId: ids.dayStart, userId: withMeetings.id, name: "Window Employee", email: withMeetings.email, status: "INVITED",
    });
    expect(row.attendees.find((a) => !a.userId)).toMatchObject({ name: "Outside Person", email: "outside@agencyos.test", status: "ACCEPTED" });
    expect(rows.find((m) => m.id === ids.dayEnd)!.attendees).toMatchObject([{ userId: null, name: "Guest", email: "", status: "DECLINED" }]);
    expect(rows.find((m) => m.id === ids.early)).toMatchObject({ organizerId: null, organizerName: "Admin", clientName: null, projectName: null, attendees: [] });
  });

  it("pin: an employee with only the Meetings section gets the same meetings without clients, projects or addresses", async () => {
    const res = await get(withMeetings);
    expect(res.status).toBe(200);
    expect(level(names(rowsOf(res)))).toEqual(level(SHOWN));
    const row = rowsOf(res).find((m) => m.id === ids.dayStart)!;
    expect(row).toMatchObject({ clientId: null, clientName: null, projectId: null, projectName: null, organizerName: "Security Test Root" });
    expect(row.attendees.map((a) => [a.name, a.email]).sort()).toEqual([["Outside Person", ""], ["Window Employee", ""]]);
    expect(res.headers["x-total-count"]).toBeUndefined();
  });

  it("pin: a user without the Meetings section gets 403", async () => {
    expect((await get(plain)).status).toBe(403);
  });

  it("pin: the client and project filters, their 400 and 403, and an empty result", async () => {
    for (const query of [`?clientId=${clientId}`, `?projectId=${projectId}`, `?clientId=${clientId}&projectId=${projectId}`]) {
      expect(((await get(root, query)).body as Row[]).map((m) => m.id)).toEqual([ids.dayStart]);
    }
    expect((await get(root, "?clientId=nope")).status).toBe(400);
    expect((await get(root, "?projectId=nope")).status).toBe(400);
    expect((await get(withMeetings, `?clientId=${clientId}`)).status).toBe(403);
    expect((await get(withMeetings, `?projectId=${projectId}`)).status).toBe(403);
    // A deleted client's meetings stay hidden even when that client is asked for.
    for (const query of [`?clientId=${goneClientId}`, `?projectId=${crypto.randomUUID()}`]) {
      const res = await get(root, query);
      expect([res.status, res.body, res.headers["x-total-count"]]).toEqual([200, [], undefined]);
    }
  });
});

describe("GET /api/meetings?from=&to=", () => {
  it("new: both days count in full, from 00:00 IST to the last millisecond", async () => {
    const day = rowsOf(await get(root, "?from=2041-03-10&to=2041-03-10"));
    expect(level(names(day))).toEqual(["dayStart", "removed", ...SAME.map(() => "same"), "dayEnd"]);
    expect(names(rowsOf(await get(root, "?from=2041-03-11")))).toEqual(["dayAfter"]);
    expect(names(rowsOf(await get(root, "?to=2041-03-09")))).toEqual(["early", "dayBefore"]);
    expect(names(rowsOf(await get(root, "?from=2041-03-09&to=2041-03-09")))).toEqual(["dayBefore"]);
  });

  it("new: the two parts the screen reads add up to the whole list, row for row", async () => {
    for (const user of [root, withMeetings]) {
      const [all, history, recent] = [await get(user), await get(user, "?to=2041-03-09"), await get(user, "?from=2041-03-10")];
      expect(recent.body.length).toBeGreaterThan(0);
      expect(comparable([...history.body, ...recent.body])).toEqual(comparable(all.body));
    }
  });

  it("new: the window narrows the client filter and does not lift its 403", async () => {
    const both = `clientId=${clientId}`;
    expect(names(rowsOf(await get(root, `?${both}&from=2041-03-10&to=2041-03-10`)))).toEqual(["dayStart"]);
    expect((await get(root, `?${both}&from=2041-03-11`)).body).toEqual([]);
    expect((await get(withMeetings, `?${both}&from=2041-03-10`)).status).toBe(403);
    expect((await get(plain, "?from=2041-03-10")).status).toBe(403);
  });

  it("new: a value that is not a real day is a 400 naming the parameter; an empty one is ignored", async () => {
    for (const name of ["from", "to"]) {
      for (const bad of ["2041-02-30", "2041-13-01", "10-03-2041", "2041-3-1", "today", "2041-03-10T00:00:00Z", "0000-01-01"]) {
        const res = await get(root, `?${name}=${bad}`);
        expect([bad, res.status]).toEqual([bad, 400]);
        expect(JSON.stringify(res.body)).toContain(`${name} must be a date in YYYY-MM-DD format`);
      }
      expect((await get(root, `?${name}=2041-03-10&${name}=2041-03-11`)).status).toBe(400);
    }
    expect(level(names(rowsOf(await get(root, "?from=&to="))))).toEqual(level(SHOWN));
  });

  it("new: a window that ends before it starts is empty, and the last day of the calendar works", async () => {
    const backwards = await get(root, "?from=2041-03-11&to=2041-03-10");
    expect([backwards.status, backwards.body, backwards.headers["x-total-count"]]).toEqual([200, [], undefined]);
    expect(level(names(rowsOf(await get(root, "?from=0100-01-01&to=9999-12-31"))))).toEqual(level(SHOWN));
  });
});

describe("GET /api/meetings pages", () => {
  const DAY = "from=2041-03-10&to=2041-03-10";

  it("new: meetings that start together come in the order of their id", async () => {
    const same = rowsOf(await get(root)).map((m) => m.id).filter((id) => SAME.some((n) => ids[n] === id));
    expect(same).toEqual(SAME.map((n) => ids[n]).sort());
  });

  it("new: walking the pages gives each row once, in the order of the list, with the total", async () => {
    const whole = (await get(root, `?${DAY}`)).body as Row[];
    expect(whole).toHaveLength(8);
    const walked: Row[] = [];
    for (let page = 1; page <= 3; page++) {
      const res = await get(root, `?${DAY}&limit=3&page=${page}`);
      expect(res.headers["x-total-count"]).toBe("8");
      expect(res.body).toEqual(((await get(root, `?${DAY}&limit=3&offset=${(page - 1) * 3}`)).body));
      walked.push(...res.body as Row[]);
    }
    expect(walked.map((m) => m.id)).toEqual(whole.map((m) => m.id));
  });

  it("new: the total follows the filters and is also sent with an empty page", async () => {
    expect((await get(root, `?clientId=${clientId}&limit=1`)).headers["x-total-count"]).toBe("1");
    const past = await get(root, `?${DAY}&limit=3&page=9`);
    expect([past.status, past.body, past.headers["x-total-count"]]).toEqual([200, [], "8"]);
    const none = await get(root, `?clientId=${goneClientId}&limit=5`);
    expect([none.status, none.body, none.headers["x-total-count"]]).toEqual([200, [], "0"]);
  });

  it("new: a page number that is not a whole number is a 400", async () => {
    for (const query of ["?limit=abc", "?offset=-1", "?page=1.5"]) expect((await get(root, query)).status).toBe(400);
  });
});
