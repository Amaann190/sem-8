// Errors every route shares (a NUL character, a database deadlock) and the live client tokens that must stay out of the logs.
import fs from "fs";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { eq, sql } from "drizzle-orm";

const logDir = vi.hoisted(() => {
  const dir = `${process.env.TEMP || process.env.TMPDIR || "/tmp"}/platform-log-${process.pid}-${Date.now()}`;
  process.env.LOG_DIRECTORY = dir;
  process.env.LOG_LEVEL = "info";
  return dir;
});

import { db } from "@workspace/db";
import { clientCalendarSharesTable, clientsTable, contentPostsTable, fileAttachmentsTable, storedFilesTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { UPLOADS_DIR } from "../../artifacts/api-server/src/routes/uploads";
import { errorHandler, maskPublicTokens } from "../../artifacts/api-server/src/middleware/errorHandler";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, type SeededUser } from "../security/helpers";

let root: SeededUser;
let clientId: string;
const shareToken = `share-${crypto.randomUUID()}`;
const portalToken = `portal-${crypto.randomUUID()}`;

beforeAll(async () => {
  root = await createRoot();
  clientId = await createClient();
  await db.update(clientsTable).set({ portalToken }).where(eq(clientsTable.id, clientId));
  await db.insert(clientCalendarSharesTable).values({ clientId, shareToken, createdById: root.id } as typeof clientCalendarSharesTable.$inferInsert);
});

afterAll(async () => {
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  await db.delete(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.clientId, clientId));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  await db.delete(usersTable).where(eq(usersTable.id, root.id)).catch(() => {});
  try {
    fs.rmSync(logDir, { recursive: true, force: true });
  } catch {} // Windows may still hold a log file open
});

describe("a NUL character in the request", () => {
  const plain = (res: request.Response) => {
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("INVALID_VALUE");
    expect(res.body.message).toMatch(/hidden character that cannot be saved/);
  };

  it("in a text of a signed-in route answers 400 and saves nothing", async () => {
    const name = `Nul ${crypto.randomUUID()}`;
    plain(await request(app).post("/api/clients").set(bearer(root.token)).set(API_ORIGIN_HEADERS).send({ companyName: `${name}\u0000` }));
    expect(await db.select().from(clientsTable).where(sql`${clientsTable.companyName} LIKE ${`${name}%`}`)).toHaveLength(0);
  });

  it("in a public route that catches its own errors answers 400, not 500", async () => {
    plain(await request(app).post(`/api/public/calendar/${shareToken}/ideas`).send({ title: "a\u0000b" }));
    expect(await db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId))).toHaveLength(0);
  });

  it("in the address, a nested value or a key answers 400", async () => {
    plain(await request(app).get("/api/public/portal/a%00b"));
    plain(await request(app).get("/api/clients?search=a%00b").set(bearer(root.token)));
    plain(await request(app).post("/api/clients").set(bearer(root.token)).send({ companyName: "ok", list: [{ deep: "\u0000" }] }));
    plain(await request(app).post("/api/clients").set(bearer(root.token)).send({ companyName: "ok", "a\u0000": 1 }));
  });

  it("does not touch ordinary text, or a very deeply nested body", async () => {
    expect((await request(app).get("/api/clients?search=100%2500").set(bearer(root.token))).status).toBe(200);
    const deep = `{"title":${"[".repeat(200_000)}${"]".repeat(200_000)}}`;
    const res = await request(app).post(`/api/public/calendar/${shareToken}/ideas`).set("Content-Type", "application/json").send(deep);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Idea title is required");
  });

  it("directly in a list, or in a key inside a list, answers 400", async () => {
    plain(await request(app).post("/api/clients").set(bearer(root.token)).send({ companyName: "ok", list: [1, null, "ok", "a\u0000"] }));
    plain(await request(app).post("/api/clients").set(bearer(root.token)).send({ companyName: "ok", list: [1, { "a\u0000": 1 }, 2] }));
  });

  it("is looked for without holding up the server on a body of a million numbers", async () => {
    const body = `{"title":[${"1,".repeat(990_000)}1]}`;
    // The same body through a server that only reads it: the difference is what our own middleware costs.
    const readOnly = express();
    readOnly.use(express.json({ limit: "2mb" }));
    readOnly.use((_req, res) => void res.status(400).json({}));
    const send = async (server: express.Express) => {
      const start = performance.now();
      const res = await request(server).post(`/api/public/calendar/${shareToken}/ideas`).set("Content-Type", "application/json").send(body);
      expect(res.status).toBe(400);
      return performance.now() - start;
    };
    const parse = () => {
      const start = performance.now();
      JSON.parse(body);
      return performance.now() - start;
    };
    // The best of several runs, measured against JSON.parse, so a slow or busy machine does not decide the result.
    const best = { ours: Infinity, plain: Infinity, parse: Infinity };
    for (let i = 0; i < 6; i++) {
      best.ours = Math.min(best.ours, await send(app));
      best.plain = Math.min(best.plain, await send(readOnly));
      best.parse = Math.min(best.parse, parse());
    }
    expect(best.ours - best.plain, JSON.stringify(best)).toBeLessThan(best.parse * 7);
  }, 60_000);
});

describe("a broken file upload", () => {
  const part = (name: string) => `--xyz\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nhello\r\n`;
  const send = (address: string, body: string) =>
    request(app).post(address).set(bearer(root.token)).set(API_ORIGIN_HEADERS).set("Content-Type", "multipart/form-data; boundary=xyz").send(body);

  it.each(["/api/uploads", "/api/attachments/upload?entityType=client&entityId="])("answers 400 with a plain message at %s", async (route) => {
    const address = route.endsWith("=") ? route + clientId : route;
    const broken = { "a NUL in the file name": `${part("a\u0000b.txt")}--xyz--\r\n`, "a body that stops early": part("a.txt") };
    for (const [what, body] of Object.entries(broken)) {
      const res = await send(address, body);
      expect(res.status, `${what}: ${res.text}`).toBe(400);
      expect(res.body.error, what).toEqual({ code: "BAD_REQUEST", message: "The file could not be read. Please choose it again." });
    }
    // The same request with a good file is accepted, so the 400 is about the broken body.
    const good = await send(address, `${part("a.txt")}--xyz--\r\n`);
    expect(good.status, good.text).toBe(201);
    const filename = path.basename(good.body.attachment?.url ?? good.body.url);
    fs.rmSync(path.join(UPLOADS_DIR, filename));
    await db.delete(storedFilesTable).where(eq(storedFilesTable.filename, filename));
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.entityId, clientId));
  });
});

/** Runs a database step behind the real error handler, over HTTP. */
const failing = (step: () => Promise<unknown>) => {
  const small = express();
  small.get("/", (_req, _res, next) => void step().then(() => next(new Error("the step did not fail")), next));
  small.use(errorHandler);
  return request(small).get("/");
};

describe("database errors that reach the error handler", () => {
  it("text that Postgres refuses answers 400, as text and as JSON", async () => {
    for (const step of [() => db.execute(sql`select ${"a\u0000b"}::text`), () => db.execute(sql`select (${'{"a":"\\u0000"}'}::jsonb)->>'a'`)]) {
      const res = await failing(step);
      expect(res.status, res.text).toBe(400);
      expect(res.body.error.code).toBe("INVALID_VALUE");
    }
  });

  it("a real deadlock answers 409 and asks to try again", async () => {
    const lock = (tx: { execute: typeof db.execute }, key: number) => tx.execute(sql`select pg_advisory_xact_lock(771204, ${key}::int)`);
    let ready = 0;
    let bothHold!: () => void;
    const both = new Promise<void>((resolve) => (bothHold = resolve));
    const crossing = (first: number, second: number) => () =>
      db.transaction(async (tx) => {
        await lock(tx, first);
        if (++ready === 2) bothHold();
        await both;
        await lock(tx, second);
      });
    const answers = await Promise.all([failing(crossing(1, 2)), failing(crossing(2, 1))]);
    const loser = answers.filter((r) => r.status === 409);
    expect(loser, answers.map((r) => r.text).join()).toHaveLength(1);
    expect(loser[0].body.error).toEqual({ code: "CONFLICT", message: "Someone else was changing the same records at the same moment. Please try again." });
  });

  it("a serialization failure answers 409 and asks to try again", async () => {
    const res = await failing(() => db.execute(sql`do $$ begin raise exception 'could not serialize access' using errcode = '40001'; end $$`));
    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toMatch(/try again/);
  });
});

describe("client link tokens in the logs", () => {
  it("masks the token in every public address and keeps the rest", () => {
    const T = "abc123";
    for (const prefix of ["/api/public", "/public", "/api/v1/public", "/API/Public"]) {
      for (const kind of ["portal", "client-portal", "calendar", "content", "content-calendar", "proposals", "proposal"]) {
        expect(maskPublicTokens(`${prefix}/${kind}/${T}`)).toBe(`${prefix}/${kind}/[token]`);
        expect(maskPublicTokens(`${prefix}/${kind}/${T}/approve/post-1`)).toBe(`${prefix}/${kind}/[token]/approve/post-1`);
      }
    }
    for (const page of ["/portal", "/share/calendar", "/share/content", "/share/proposal", "/content-calendar/share"]) {
      expect(maskPublicTokens(`${page}/${T}?x=1`)).toBe(`${page}/[token]?x=1`);
    }
    for (const name of ["token", "share", "shareToken", "proposal"]) {
      expect(maskPublicTokens(`/?a=1&${name}=${T}&b=2`)).toBe(`/?a=1&${name}=[token]&b=2`);
    }
    for (const other of ["/api/content/post-1", "/api/clients/c-1/portal-token/rotate", "/api/proposals/p-1", "/portal", "/api/tasks?month=2026-12"]) {
      expect(maskPublicTokens(other)).toBe(other);
    }
  });

  it("writes the requests to the log files without the token", async () => {
    expect((await request(app).get(`/api/public/portal/${portalToken}`)).status).toBe(200);
    expect((await request(app).get(`/api/public/calendar/${shareToken}`)).status).toBe(200);
    await request(app).get(`/portal/${portalToken}`);
    // These two reach the error handler, which writes its own line.
    const broken = await request(app).post(`/api/public/calendar/${shareToken}/ideas?token=${shareToken}`).set("Content-Type", "application/json").send("{broken");
    expect(broken.status).toBe(400);
    expect((await request(app).get(`/api/public/portal/${portalToken}%ZZ`)).status).toBe(400);

    const read = () => fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), "utf8")).join("\n");
    await vi.waitFor(() => {
      const text = read();
      expect(text).toContain('"/api/public/calendar/[token]"');
      expect(text).toContain('"/portal/[token]"');
      expect(text).toContain("/api/public/calendar/[token]/ideas?token=[token]");
      expect(text).toContain("Failed to decode the address");
    }, { timeout: 10_000, interval: 100 });
    expect(read()).not.toContain(portalToken);
    expect(read()).not.toContain(shareToken);
  });
});
