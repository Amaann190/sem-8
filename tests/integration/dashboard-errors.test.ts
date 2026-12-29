// What the dashboard answers when its figures cannot be read: try again after a clash in the database, else one plain message.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, sql } from "drizzle-orm";

/** When set, runs instead of reading the figures. */
const step = vi.hoisted(() => ({ fail: null as null | (() => Promise<unknown>) }));
vi.mock("../../artifacts/api-server/src/services/dashboardService", async (original) => {
  const real = await original<typeof import("../../artifacts/api-server/src/services/dashboardService")>();
  return { ...real, getDashboardStatsService: (userId: string) => (step.fail ? step.fail() : real.getDashboardStatsService(userId)) };
});

import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, type SeededUser } from "../security/helpers";

let root: SeededUser;
beforeAll(async () => { root = await createRoot(); });
afterEach(() => { step.fail = null; });
afterAll(async () => { await db.delete(usersTable).where(eq(usersTable.id, root.id)).catch(() => {}); });

const stats = () => request(app).get("/api/dashboard/stats").set(bearer(root.token));
/** A real Postgres error with this code. */
const raise = (code: string) => () => db.execute(sql.raw(`do $$ begin raise exception 'internal detail' using errcode = '${code}'; end $$`));

describe("GET /dashboard/stats when the database fails", () => {
  it.each([["deadlock", "40P01"], ["serialization failure", "40001"]])("a %s answers 409 and asks to try again", async (_name, code) => {
    step.fail = raise(code);
    const res = await stats();
    expect(res.status, res.text).toBe(409);
    expect(res.body.error).toEqual({ code: "CONFLICT", message: "Someone else was changing the same records at the same moment. Please try again." });
    step.fail = null;
    expect((await stats()).status).toBe(200);
  });

  // The request carries no values, so an unreadable stored value is a server fault and not the caller's mistake.
  it.each([["unreadable stored value", "22P02"], ["missing table", "42P01"]])("a %s still answers 500 without the detail", async (_name, code) => {
    step.fail = raise(code);
    const res = await stats();
    expect(res.status, res.text).toBe(500);
    expect(res.body.message).toBe("Could not load dashboard statistics");
    expect(res.text).not.toContain("internal detail");
  });
});
