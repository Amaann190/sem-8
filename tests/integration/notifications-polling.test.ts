// GET /notifications: what the list, the filters, the unread count and the total return, the lighter poll
// (withTotal=false), and the two indexes that serve the poll.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { inArray } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { notifications, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createUser, type SeededUser } from "../security/helpers";

type Row = typeof notifications.$inferInsert;

const people: SeededUser[] = [];
let me: SeededUser;
let other: SeededUser;
let empty: SeededUser;
/** Ids of my rows by title, and every row of mine as the API should send it, newest first. */
const idOf = new Map<string, string>();
let expected: Array<Record<string, unknown>> = [];

const at = (minute: number) => new Date(Date.UTC(2025, 0, 15, 10, minute));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

async function person(name: string): Promise<SeededUser> {
  const u = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name });
  people.push(u);
  return u;
}

const list = (user: SeededUser, query: Record<string, string | number> = {}) =>
  request(app).get("/api/notifications").query(query).set(bearer(user.token));

const titles = (res: { body: { notifications: Array<{ title: string }> } }) => res.body.notifications.map((n) => n.title);

beforeAll(async () => {
  me = await person("Poll Me");
  other = await person("Poll Other");
  empty = await person("Poll Empty");

  // Inserted out of order on purpose: the list must sort by created_at, not by insertion.
  const mine: Row[] = [
    { userId: me.id, title: "c read by flag only", message: "m", isRead: true, readAt: null, type: "TASK", priority: "HIGH", createdAt: at(3) },
    { userId: me.id, title: "a unread", message: "needle in the message", type: "SYSTEM", referenceType: "TASK", referenceId: "t-1", metadata: { k: 1 }, createdAt: at(1) },
    { userId: me.id, title: "f unread, soft deleted", message: "m", type: "LEAVE", deletedAt: at(9), createdAt: at(6) },
    { userId: me.id, title: "b read", message: "m", isRead: true, readAt: at(8), type: "PROJECT", priority: "URGENT", createdAt: at(2) },
    { userId: me.id, title: "e unread, expired NEEDLE", message: "m", type: "MEETING", expiresAt: at(7), createdAt: at(5) },
    { userId: me.id, title: "d read by time only", message: "m", isRead: false, readAt: at(8), type: "SYSTEM", createdAt: at(4) },
  ];
  const saved = await db.insert(notifications).values(mine).returning();
  for (const row of saved) idOf.set(row.title, row.id);
  expected = saved
    .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())
    .map((row) => ({
      ...row,
      isRead: row.isRead || row.readAt !== null,
      readAt: iso(row.readAt),
      expiresAt: iso(row.expiresAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      deletedAt: iso(row.deletedAt),
    }));

  await db.insert(notifications).values([
    { userId: other.id, title: "not mine, needle", message: "m", type: "TASK", createdAt: at(30) },
    { userId: other.id, title: "not mine, read", message: "m", isRead: true, readAt: at(31), createdAt: at(31) },
  ]);
});

afterAll(async () => {
  const ids = people.map((p) => p.id);
  if (ids.length === 0) return;
  await db.delete(notifications).where(inArray(notifications.userId, ids));
  await db.delete(usersTable).where(inArray(usersTable.id, ids));
});

describe("GET /notifications without the new parameter", () => {
  it("pin: sends the caller's rows newest first with every column, the unread count and the total", async () => {
    const res = await list(me);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["notifications", "unreadCount"]);
    expect(res.body.notifications).toEqual(expected);
    expect(titles(res).map((t) => t[0])).toEqual(["f", "e", "d", "c", "b", "a"]);
    // Unread needs both: the flag is false AND there is no read time. Soft-deleted and expired rows count, as they are listed.
    expect(res.body.unreadCount).toBe(3);
    expect(res.headers["x-total-count"]).toBe("6");
    expect(res.headers["access-control-expose-headers"]).toMatch(/x-total-count/i);
  });

  it("pin: a user without notifications gets an empty list, zero unread and a total of 0", async () => {
    const res = await list(empty);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ notifications: [], unreadCount: 0 });
    expect(res.headers["x-total-count"]).toBe("0");
  });

  it.each([
    ["isRead=false", { isRead: "false" }, "fea"],
    ["isRead=true", { isRead: "true" }, "dcb"],
    ["isRead=ALL", { isRead: "ALL" }, "fedcba"],
    ["an empty isRead", { isRead: "" }, "fedcba"],
    ["an unknown isRead", { isRead: "maybe" }, "fedcba"],
    ["type, also matched on the reference type", { type: "TASK" }, "ca"],
    ["type=ALL", { type: "ALL" }, "fedcba"],
    ["priority", { priority: "URGENT" }, "b"],
    ["priority=ALL", { priority: "ALL" }, "fedcba"],
    ["search in title and message, any case", { search: " needle " }, "ea"],
    ["filters together", { search: "needle", isRead: "false", type: "MEETING" }, "e"],
    ["a filter that matches nothing", { type: "NOPE" }, ""],
  ])("pin: %s narrows the rows and the total, never the unread count", async (_name, query, letters) => {
    const res = await list(me, query as Record<string, string>);
    expect(res.status).toBe(200);
    expect(titles(res).map((t) => t[0]).join("")).toBe(letters);
    expect(res.headers["x-total-count"]).toBe(String(letters.length));
    expect(res.body.unreadCount).toBe(3);
  });

  it.each([
    ["limit", { limit: 2 }, "fe"],
    ["limit and offset", { limit: 2, offset: 3 }, "cb"],
    ["limit and page", { limit: 2, page: 2 }, "dc"],
    ["limit=0, raised to 1", { limit: 0 }, "f"],
    ["a limit over the maximum", { limit: 5000 }, "fedcba"],
    ["an offset past the end", { offset: 50 }, ""],
  ])("pin: %s slices the rows and keeps the total and the unread count", async (_name, query, letters) => {
    const res = await list(me, query as unknown as Record<string, number>);
    expect(res.status).toBe(200);
    expect(titles(res).map((t) => t[0]).join("")).toBe(letters);
    expect(res.headers["x-total-count"]).toBe("6");
    expect(res.body.unreadCount).toBe(3);
  });

  it("pin: a limit that is not a whole number is refused", async () => {
    expect((await list(me, { limit: "abc" })).status).toBe(400);
    expect((await list(me, { offset: -1 })).status).toBe(400);
  });

  it("pin: 100 rows without a limit, 200 at most, and the unread count covers all rows", async () => {
    const many = await person("Poll Many");
    await db.insert(notifications).values(
      Array.from({ length: 205 }, (_, i) => ({ userId: many.id, title: `n${i}`, message: "m", createdAt: new Date(at(0).getTime() + i * 1000) })),
    );
    const plain = await list(many);
    expect(plain.body.notifications).toHaveLength(100);
    expect(titles(plain)[0]).toBe("n204");
    expect(plain.headers["x-total-count"]).toBe("205");
    const capped = await list(many, { limit: 1000 });
    expect(capped.body.notifications).toHaveLength(200);
    expect(capped.body.unreadCount).toBe(205);
  });

  it("pin: the unread count follows mark read, delete and mark all read", async () => {
    const u = await person("Poll Changes");
    const rows = await db
      .insert(notifications)
      .values([1, 2, 3, 4].map((i) => ({ userId: u.id, title: `n${i}`, message: "m", createdAt: at(i) })))
      .returning({ id: notifications.id });
    const unread = async () => (await list(u, { limit: 1 })).body.unreadCount as number;
    expect(await unread()).toBe(4);
    await request(app).patch(`/api/notifications/${rows[0].id}/read`).set(bearer(u.token)).expect(200);
    expect(await unread()).toBe(3);
    await request(app).delete(`/api/notifications/${rows[1].id}`).set(bearer(u.token)).expect(200);
    expect(await unread()).toBe(2);
    await request(app).patch("/api/notifications/read-all").set(bearer(u.token)).expect(200);
    expect(await unread()).toBe(0);
    expect((await list(me)).body.unreadCount).toBe(3);
  });
});

/** The statements a request sends to the notifications table, with their parameters. */
async function notificationQueries(run: () => Promise<unknown>): Promise<Array<{ text: string; values: unknown[] }>> {
  const spy = vi.spyOn(pool, "query");
  try {
    await run();
    return (spy.mock.calls as unknown[][])
      .map(([query, values]) => ({
        text: typeof query === "string" ? query : (query as { text: string }).text,
        values: (values ?? (query as { values?: unknown[] }).values ?? []) as unknown[],
      }))
      .filter((q) => q.text.includes('from "notifications"'));
  } finally {
    spy.mockRestore();
  }
}

describe("GET /notifications?withTotal=false", () => {
  it.each([
    ["alone", {}],
    ["with the bell's limit", { limit: 25 }],
    ["with the dashboard's limit", { limit: 1 }],
    ["with an offset", { limit: 2, offset: 3 }],
    ["with filters", { isRead: "false", search: "needle" }],
    ["with a filter that matches nothing", { type: "NOPE" }],
  ])("new: %s it sends the same body, without the total header", async (_name, query) => {
    const full = await list(me, query as Record<string, string | number>);
    const light = await list(me, { ...query, withTotal: "false" } as Record<string, string | number>);
    expect(light.status).toBe(200);
    expect(light.body).toEqual(full.body);
    expect(full.headers["x-total-count"]).toMatch(/^\d+$/);
    expect(light.headers).not.toHaveProperty("x-total-count");
  });

  it.each(["true", "", "0", "FALSE"])("new: any other value (%j) keeps the total", async (withTotal) => {
    const res = await list(me, { withTotal });
    expect(res.status).toBe(200);
    expect(res.headers["x-total-count"]).toBe("6");
  });

  it("new: it reads the table twice instead of three times", async () => {
    expect(await notificationQueries(() => list(me, { limit: 25 }))).toHaveLength(3);
    expect(await notificationQueries(() => list(me, { limit: 25, withTotal: "false" }))).toHaveLength(2);
  });
});

describe("indexes on notifications", () => {
  it("new: has the two poll indexes and no longer the two single-column ones they replace", async () => {
    const { rows } = await pool.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'notifications' ORDER BY indexname",
    );
    expect(rows.map((r) => r.indexname)).toEqual([
      "notifications_created_at_idx",
      "notifications_pkey",
      "notifications_reference_idx",
      "notifications_sender_idx",
      "notifications_user_id_created_at_idx",
      "notifications_user_id_unread_idx",
    ]);
    const def = (name: string) => rows.find((r) => r.indexname === name)?.indexdef;
    expect(def("notifications_user_id_created_at_idx")).toMatch(/USING btree \(user_id, created_at\)$/);
    expect(def("notifications_user_id_unread_idx")).toMatch(/USING btree \(user_id\) WHERE \(\(is_read = false\) AND \(read_at IS NULL\)\)$/);
  });

  it("new: Postgres uses them for the two statements a poll sends", async () => {
    const sent = await notificationQueries(() => list(me, { limit: 25, withTotal: "false" }));
    const page = sent.find((q) => q.text.includes("order by"))!;
    const unread = sent.find((q) => q.text.includes("count(*)"))!;
    const client = await pool.connect();
    try {
      // Enough rows for a scan of the whole table to be the worse plan; rolled back, so nothing stays.
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO notifications (id, user_id, title, message, is_read, read_at, created_at)
         SELECT gen_random_uuid()::text, u, 't', 'm', n % 50 <> 0, CASE WHEN n % 50 <> 0 THEN now() END, now() - n * interval '1 minute'
           FROM generate_series(1, 3000) n, unnest($1::text[]) u`,
        [[me.id, other.id, empty.id]],
      );
      await client.query("ANALYZE notifications");
      const plan = async (q: { text: string; values: unknown[] }) =>
        (await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${q.text}`, q.values)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      const pagePlan = await plan(page);
      expect(pagePlan).toMatch(/Index Scan Backward using notifications_user_id_created_at_idx/);
      expect(pagePlan).not.toMatch(/Sort/);
      expect(await plan(unread)).toMatch(/notifications_user_id_unread_idx/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
