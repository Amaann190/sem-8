import type { Request, RequestHandler } from "express";
import type { ZodTypeAny } from "zod";
import { buildErrorBody } from "./errorHandler";

/**
 * Request validation with the zod schemas generated from lib/api-spec/openapi.yaml (@workspace/api-zod).
 *
 *   router.post("/", validateBody(CreateClientBody), handler)
 *
 * The body is only CHECKED, never replaced: routes keep reading `req.body` as before, so fields the spec does
 * not list are not stripped. A failure answers 400 `VALIDATION_ERROR` with `details: [{ path, message }]`.
 */
function fail(res: any, where: string, issues: Array<{ path: Array<string | number>; message: string; code?: string }>, override?: string) {
  const first = issues[0];
  const path = first?.path?.length ? first.path.join(".") : "";
  const message = override ?? (first ? `${path ? `${path}: ` : ""}${first.message}` : `Invalid ${where}`);
  return res.status(400).json(
    buildErrorBody(400, message, {
      code: "VALIDATION_ERROR",
      field: first?.path?.length ? String(first.path[0]) : undefined,
      details: issues.map((i) => ({ in: where, path: i.path.join("."), message: i.message, code: i.code })),
    }),
  );
}

function check(schema: ZodTypeAny, value: unknown, where: string, res: any, next: () => void, override?: string) {
  const result = schema.safeParse(value);
  if (result.success) return next();
  return fail(res, where, result.error.issues as any, override);
}

/** `message` replaces the generic "field: reason" text with a friendlier one; `details` still lists every issue. */
export function validateBody(schema: ZodTypeAny, message?: string): RequestHandler {
  return (req, res, next) => check(schema, req.body ?? {}, "body", res, next, message);
}

export function validateQuery(schema: ZodTypeAny): RequestHandler {
  return (req, res, next) => check(schema, req.query, "query", res, next);
}

export function validateParams(schema: ZodTypeAny): RequestHandler {
  return (req, res, next) => check(schema, req.params, "params", res, next);
}

/** For handlers that want the parsed value themselves. Throws a ZodError (errorHandler turns it into a 400). */
export function parseWith<T extends ZodTypeAny>(schema: T, value: unknown): ReturnType<T["parse"]> {
  return schema.parse(value);
}

export type ValidatedRequest = Request;
