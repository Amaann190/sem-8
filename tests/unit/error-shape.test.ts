import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { ZodError, z } from "zod";
import { createError, errorHandler, errorShape, mapPgError, normalizeErrorBody } from "../../artifacts/api-server/src/middleware/errorHandler";
import { validateBody, validateQuery } from "../../artifacts/api-server/src/middleware/validate";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(errorShape);
  app.get("/legacy", (_req, res) => res.status(404).json({ error: "Client not found" }));
  app.get("/legacy-code", (_req, res) => res.status(409).json({ error: "Taken", code: "TAKEN", field: "name", reason: "x" }));
  app.get("/ok", (_req, res) => res.json({ error: "this is data, not an error" }));
  app.get("/thrown", () => { throw createError("Nope", 403, "NOPE", "who", { a: 1 }); });
  app.get("/boom", () => { throw new Error("select * from secret_table failed"); });
  app.get("/zod", () => { z.object({ n: z.number() }).parse({ n: "x" }); });
  app.get("/pg-unique", () => { throw Object.assign(new Error("dup"), { cause: Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505", severity: "ERROR", constraint: "users_email_key", table: "users", detail: "Key (email)=(a@b.c) already exists." }) }); });
  app.get("/pg-fk-delete", () => { throw Object.assign(new Error("Failed query"), { cause: Object.assign(new Error('update or delete on table "clients" violates foreign key constraint "x" on table "invoices"'), { code: "23503", severity: "ERROR", constraint: "x" }) }); });
  app.get("/pg-fk-insert", () => { throw Object.assign(new Error("q"), { cause: Object.assign(new Error('insert or update on table "invoices" violates foreign key constraint "y"'), { code: "23503", severity: "ERROR", constraint: "y" }) }); });
  app.get("/pg-input", () => { throw Object.assign(new Error("invalid input syntax for type uuid"), { code: "22P02", severity: "ERROR", routine: "string_to_uuid" }); });
  app.get("/pg-check", () => { throw Object.assign(new Error("check"), { code: "23514", severity: "ERROR" }); });
  app.post("/validated", validateBody(z.object({ name: z.string(), qty: z.number() })), (_req, res) => res.json({ ok: true }));
  app.post("/validated-lines", validateBody(z.object({ items: z.array(z.object({ description: z.string() })) })), (_req, res) => res.json({ ok: true }));
  app.post("/validated-login", validateBody(z.object({ email: z.string() }), "Email and password are required"), (_req, res) => res.json({ ok: true }));
  app.get("/validated-query", validateQuery(z.object({ limit: z.coerce.number() })), (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
}

describe("error shape", () => {
  const app = makeApp();

  it("rewrites a legacy { error: string } body and keeps a top-level message", async () => {
    const res = await request(app).get("/legacy");
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ code: "NOT_FOUND", message: "Client not found" });
    expect(res.body.message).toBe("Client not found");
    expect(res.body.code).toBe("NOT_FOUND");
  });

  it("keeps code, field and extra keys from a legacy body", async () => {
    const res = await request(app).get("/legacy-code");
    expect(res.body.error).toMatchObject({ code: "TAKEN", message: "Taken", field: "name" });
    expect(res.body.reason).toBe("x");
    expect(res.body.field).toBe("name");
  });

  it("leaves successful bodies alone", async () => {
    const res = await request(app).get("/ok");
    expect(res.body).toEqual({ error: "this is data, not an error" });
  });

  it("serialises createError with code, field and details", async () => {
    const res = await request(app).get("/thrown");
    expect(res.status).toBe(403);
    expect(res.body.error).toEqual({ code: "NOPE", message: "Nope", field: "who", details: { a: 1 } });
  });

  it("hides internal text for unexpected errors", async () => {
    const res = await request(app).get("/boom");
    expect(res.status).toBe(500);
    expect(res.body.error).toEqual({ code: "INTERNAL_ERROR", message: "Internal server error" });
    expect(JSON.stringify(res.body)).not.toMatch(/secret_table/);
  });

  it("turns zod failures into 400 VALIDATION_ERROR with details", async () => {
    const res = await request(app).get("/zod");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it("validateBody rejects a wrong type and passes a good body", async () => {
    const bad = await request(app).post("/validated").send({ name: "a", qty: "3" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION_ERROR");
    expect(bad.body.error.field).toBe("qty");
    const good = await request(app).post("/validated").send({ name: "a", qty: 3, extra: true });
    expect(good.status).toBe(200);
  });

  it("says that a missing field is required, and leaves details as zod gave them", async () => {
    const issue = (path: string) => ({ in: "body", path, message: expect.stringMatching(/received undefined/), code: "invalid_type" });
    const one = await request(app).post("/validated").send({ qty: 3 });
    expect(one.status).toBe(400);
    expect(one.body.error).toEqual({ code: "VALIDATION_ERROR", message: "name is required", field: "name", details: [issue("name")] });
    expect(one.body.message).toBe("name is required");

    const nothing = await request(app).post("/validated");
    expect(nothing.body.error).toEqual({ code: "VALIDATION_ERROR", message: "name is required", field: "name", details: [issue("name"), issue("qty")] });

    const nested = await request(app).post("/validated-lines").send({ items: [{ description: "a" }, {}] });
    expect(nested.body.error).toEqual({ code: "VALIDATION_ERROR", message: "items.1.description is required", field: "items", details: [issue("items.1.description")] });

    const query = await request(app).get("/validated-query");
    expect(query.body.error).toMatchObject({ code: "VALIDATION_ERROR", message: "limit is required", field: "limit" });
  });

  it.each([
    ["a wrong type", "/validated", { name: "a", qty: "3" }, "qty: "],
    ["null", "/validated", { name: null, qty: 3 }, "name: "],
    ["a wrong type in a list", "/validated-lines", { items: [{ description: 5 }] }, "items.0.description: "],
    ["a wrong type before a missing field", "/validated", { name: 1 }, "name: "],
    ["a list instead of a body", "/validated", [], ""],
  ])("keeps the reason zod gives for %s", async (_what, url, body, start) => {
    const res = await request(app).post(url).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe(start + res.body.error.details[0].message);
    expect(res.body.error.message).not.toMatch(/is required/);
  });

  it("lists only the first 20 problems, so a body full of mistakes gets a short answer", async () => {
    const details = (count: number, path: (i: number) => string) => Array.from({ length: count }, (_, i) => expect.objectContaining({ in: "body", path: path(i) }));
    const send = (items: unknown[]) => request(app).post("/validated-lines").send({ items });

    const many = await send(Array(1000).fill(5));
    expect(many.status).toBe(400);
    expect(many.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "items", message: `items.0: ${many.body.error.details[0].message}` });
    expect(many.body.error.details).toEqual(details(20, (i) => `items.${i}`));
    expect(many.text.length).toBeLessThan(4000);

    const twenty = await send(Array(20).fill({}));
    expect(twenty.body.error.message).toBe("items.0.description is required");
    expect(twenty.body.error.details).toEqual(details(20, (i) => `items.${i}.description`));
  });

  it("answers with the route's own message when it has one", async () => {
    for (const body of [{}, { email: 5 }]) {
      const res = await request(app).post("/validated-login").send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", message: "Email and password are required", field: "email" });
      expect(res.body.error.details).toHaveLength(1);
    }
  });

  it("maps Postgres errors to client errors without SQL detail", async () => {
    const u = await request(app).get("/pg-unique");
    expect(u.status).toBe(409);
    expect(u.body.error).toEqual({ code: "ALREADY_EXISTS", message: "Already exists" });
    const d = await request(app).get("/pg-fk-delete");
    expect(d.status).toBe(409);
    expect(d.body.error.message).toBe("This record is still used by other records");
    const i = await request(app).get("/pg-fk-insert");
    expect(i.status).toBe(400);
    expect(i.body.error.code).toBe("INVALID_REFERENCE");
    expect((await request(app).get("/pg-input")).status).toBe(400);
    expect((await request(app).get("/pg-check")).status).toBe(400);
    for (const r of [u, d, i]) expect(JSON.stringify(r.body)).not.toMatch(/users_email_key|invoices|clients|a@b\.c/);
  });

  it("normalizeErrorBody passes non-error shapes through", () => {
    expect(normalizeErrorBody(400, [1, 2])).toEqual([1, 2]);
    expect(normalizeErrorBody(400, { rows: [] })).toEqual({ rows: [] });
    expect(mapPgError(new Error("plain"))).toBeNull();
    expect(new ZodError([]).issues).toEqual([]);
  });
});
