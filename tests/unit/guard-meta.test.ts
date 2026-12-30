import { describe, expect, it } from "vitest";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { z } from "zod";
import { guardOf, tagGuard, type GuardMeta } from "../../artifacts/api-server/src/middleware/guardMeta";
import { validateBody, validateParams, validateQuery } from "../../artifacts/api-server/src/middleware/validate";

const KEY = Symbol.for("agencyos.guard");

describe("guard marks", () => {
  const sync: RequestHandler = (_req, _res, next) => next();
  const asynchronous: RequestHandler = async (_req, _res, next) => {
    await Promise.resolve();
    next();
  };
  const onError: ErrorRequestHandler = (err, _req, _res, next) => next(err);

  it.each([
    ["a sync handler", sync, 3],
    ["an async handler", asynchronous, 3],
    ["an error handler", onError, 4],
  ])("returns the same function and gives the mark back for %s", (_name, handler, argumentCount) => {
    const meta: GuardMeta = { kind: "permission", anyOf: ["clients.view"] };
    expect(tagGuard(handler, meta)).toBe(handler);
    expect(guardOf(handler)).toBe(meta);
    // Express tells error handlers apart by their argument count.
    expect(handler.length).toBe(argumentCount);
  });

  it("gives undefined for anything without a mark", () => {
    for (const value of [() => undefined, null, undefined, 7, "text", {}, [() => undefined]]) {
      expect(guardOf(value)).toBeUndefined();
    }
  });

  it("replaces the first mark with the second", () => {
    const handler = () => undefined;
    tagGuard(handler, { kind: "auth" });
    tagGuard(handler, { kind: "check", name: "meetingsSection", except: ["GET /:id"] });
    expect(guardOf(handler)).toEqual({ kind: "check", name: "meetingsSection", except: ["GET /:id"] });
  });

  it("stores the mark under the shared symbol, out of sight when the handler is enumerated", () => {
    const handler = tagGuard(() => undefined, { kind: "helper", name: "validateBody" });
    expect(Object.getOwnPropertyDescriptor(handler, KEY)).toMatchObject({
      value: { kind: "helper", name: "validateBody" },
      enumerable: false,
    });
    expect(Object.keys(handler)).toEqual([]);
    expect(Object.getOwnPropertySymbols({ ...handler })).toEqual([]);
  });

  it.each([
    ["validateBody", validateBody],
    ["validateQuery", validateQuery],
    ["validateParams", validateParams],
  ])("%s marks itself with the schema it was given, out of sight when the mark is compared or printed", (name, validate) => {
    const schema = z.object({ id: z.string() });
    const meta = guardOf(validate(schema)) as Extract<GuardMeta, { kind: "helper" }>;
    expect(meta.schema).toBe(schema);
    expect(JSON.stringify(meta)).toBe(JSON.stringify({ kind: "helper", name }));
  });
});
