// A database clash or fault while a client uses a shared link: a plain "try again" for a clash, a bare 500 for the rest.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientCalendarSharesTable, clientsTable, contentPostsTable, proposalsTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, createClient } from "../security/helpers";

let clientId: string;
const shareToken = crypto.randomUUID();
const proposalToken = crypto.randomUUID();
const tag = crypto.randomUUID().slice(0, 8);
const [clash, broken] = [`clash-${tag}`, `broken-${tag}`];

const send = (path: string, body: object = {}) => request(app).post(`/api/public/${path}`).set(API_ORIGIN_HEADERS).send(body);
const addPost = async (title: string) =>
  (
    await db
      .insert(contentPostsTable)
      .values({ title, clientId, platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", internalApprovalStatus: "APPROVED", scheduledAt: "2099-01-01" })
      .returning()
  )[0];
const row = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];

beforeAll(async () => {
  clientId = await createClient();
  await db.insert(clientCalendarSharesTable).values({ id: crypto.randomUUID(), clientId, shareToken, isRevoked: "false" });
  await db.insert(proposalsTable).values({ title: clash, clientId, status: "SENT", value: 100, shareToken: proposalToken } as typeof proposalsTable.$inferInsert);
  // Postgres itself reports the deadlock (40P01) for rows of this file, so the outcome does not depend on timing.
  await db.execute(sql`create function public_errors_test() returns trigger language plpgsql as $$
    begin
      if new.title like 'clash-%' then raise exception 'deadlock detected' using errcode = '40P01'; end if;
      if new.title like 'broken-%' then raise exception 'secret detail' using errcode = 'XX000'; end if;
      return new;
    end $$`);
  await db.execute(sql`create trigger public_errors_test before update on content_posts for each row execute function public_errors_test()`);
  await db.execute(sql`create trigger public_errors_test_insert before insert on content_posts for each row when (new.status = 'IDEA') execute function public_errors_test()`);
  await db.execute(sql`create trigger public_errors_test before update on proposals for each row execute function public_errors_test()`);
});

afterAll(async () => {
  await db.execute(sql`drop function if exists public_errors_test() cascade`);
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  await db.delete(proposalsTable).where(eq(proposalsTable.clientId, clientId));
  await db.delete(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.clientId, clientId));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
});

const CLASH = { code: "CONFLICT", message: "Someone else was changing the same records at the same moment. Please try again." };

describe("a deadlock while the client saves something", () => {
  it.each([
    ["approve", (id: string) => `approve/${id}`, {}],
    ["reject", (id: string) => `reject/${id}`, { reason: "Wrong logo" }],
    ["request-changes", (id: string) => `request-changes/${id}`, { subject: "Logo", description: "Wrong logo" }],
    ["pin-comment", (id: string) => `posts/${id}/pin-comment`, { comment: "Here" }],
  ])("%s answers 409 and asks to try again", async (_name, path, body) => {
    const post = await addPost(clash);
    const res = await send(`calendar/${shareToken}/${path(post.id)}`, body);
    expect(res.status, res.text).toBe(409);
    expect(res.body.error).toEqual(CLASH);
    expect(await row(post.id)).toEqual(post);
  });

  it("a content idea and signing a proposal answer the same", async () => {
    for (const res of [
      await send(`calendar/${shareToken}/ideas`, { title: clash }),
      await send(`proposals/${proposalToken}/accept`, { signatureName: "Asha Rao" }),
    ]) {
      expect(res.status, res.text).toBe(409);
      expect(res.body.error).toEqual(CLASH);
    }
    const [proposal] = await db.select().from(proposalsTable).where(eq(proposalsTable.shareToken, proposalToken));
    expect([proposal.status, proposal.signedAt]).toEqual(["SENT", null]);
  });
});

it("an unexpected fault still answers 500 without the database text", async () => {
  const post = await addPost(broken);
  const res = await send(`calendar/${shareToken}/approve/${post.id}`);
  expect(res.status, res.text).toBe(500);
  expect(res.body.error).toEqual({ code: "INTERNAL_ERROR", message: "Internal server error" });
  expect(res.text).not.toContain("secret");
});
