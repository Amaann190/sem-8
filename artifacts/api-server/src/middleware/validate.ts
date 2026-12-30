import type { Request, RequestHandler } from "express";
import type { ZodTypeAny, output } from "zod";
import { buildErrorBody } from "./errorHandler";
import { tagGuard, type GuardMeta } from "./guardMeta";

/**
 * Request validation with the zod schemas generated from lib/api-spec/openapi.yaml (@workspace/api-zod).
 *
 *   router.post("/", validateBody(CreateClientBody), handler)
 *
 * The body is only CHECKED, never replaced: routes keep reading `req.body` as before, so fields the spec does
 * not list are not stripped. A failure answers 400 `VALIDATION_ERROR` with `details: [{ path, message }]`.
 */

/** A list in the body can hold thousands of wrong entries. Without a limit the answer is many times the size of the request. */
const MAX_DETAILS = 20;

function fail(res: any, where: string, value: unknown, issues: Array<{ path: Array<string | number>; message: string; code?: string }>, override?: string) {
  const first = issues[0];
  const path = first?.path?.length ? first.path.join(".") : "";
  const reason = path && first.code === "invalid_type" && isAbsent(value, first.path)
    ? `${path} is required`
    : first ? `${path ? `${path}: ` : ""}${first.message}` : `Invalid ${where}`;
  const message = override ?? reason;
  return res.status(400).json(
    buildErrorBody(400, message, {
      code: "VALIDATION_ERROR",
      field: first?.path?.length ? String(first.path[0]) : undefined,
      details: issues.slice(0, MAX_DETAILS).map((i) => ({ in: where, path: i.path.join("."), message: i.message, code: i.code })),
    }),
  );
}

/** True when nothing was sent at `path`. `null` was sent, so it does not count. */
function isAbsent(value: unknown, path: Array<string | number>): boolean {
  return path.reduce<unknown>((at, key) => (at as Record<string | number, unknown> | null | undefined)?.[key], value) === undefined;
}

function check(schema: ZodTypeAny, value: unknown, where: string, res: any, next: () => void, override?: string) {
  const result = schema.safeParse(value);
  if (result.success) return next();
  return fail(res, where, value, result.error.issues as any, override);
}

/**
 * The guard mark of a validator. Tests read `schema` from it to see which schema a route checks with. It is not
 * enumerable: tests/helpers/route-walker.ts compares and prints marks as JSON, and a schema is thousands of characters.
 */
function validatorMark(name: string, schema: ZodTypeAny): GuardMeta {
  return Object.defineProperty<GuardMeta>({ kind: "helper", name }, "schema", { value: schema, enumerable: false });
}

/** `message` replaces the generic "field: reason" or "field is required" text with a friendlier one; `details` lists the first 20 issues. */
export function validateBody(schema: ZodTypeAny, message?: string): RequestHandler {
  return tagGuard<RequestHandler>((req, res, next) => check(schema, req.body ?? {}, "body", res, next, message), validatorMark("validateBody", schema));
}

export function validateQuery(schema: ZodTypeAny): RequestHandler {
  return tagGuard<RequestHandler>((req, res, next) => check(schema, req.query, "query", res, next), validatorMark("validateQuery", schema));
}

export function validateParams(schema: ZodTypeAny): RequestHandler {
  return tagGuard<RequestHandler>((req, res, next) => check(schema, req.params, "params", res, next), validatorMark("validateParams", schema));
}

/** For handlers that want the parsed value themselves. Throws a ZodError (errorHandler turns it into a 400). */
export function parseWith<T extends ZodTypeAny>(schema: T, value: unknown): output<T> {
  return schema.parse(value);
}

export type ValidatedRequest = Request;
