import type { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { logger } from "../lib/logger";

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  field?: string;
  details?: unknown;
}

/**
 * Raise a deliberate API error. `message` is shown to the user; `code` is a stable machine-readable string
 * (defaults from the status); `field` names the offending input; `details` carries extra structured info.
 */
export function createError(message: string, statusCode = 400, code?: string, field?: string, details?: unknown): AppError {
  const err: AppError = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (field) err.field = field;
  if (details !== undefined) err.details = details;
  return err;
}

const DEFAULT_CODES: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  402: "PAYMENT_REQUIRED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  406: "NOT_ACCEPTABLE",
  409: "CONFLICT",
  410: "GONE",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "UNPROCESSABLE_ENTITY",
  423: "LOCKED",
  428: "PRECONDITION_REQUIRED",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  501: "NOT_IMPLEMENTED",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
  504: "GATEWAY_TIMEOUT",
};

export function defaultErrorCode(status: number): string {
  return DEFAULT_CODES[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "BAD_REQUEST");
}

export interface ApiErrorBody {
  /** The standard error: `{ code, message, details?, field? }`. */
  error: { code: string; message: string; details?: unknown; field?: string };
  /** Same text as `error.message`; kept at the top level so older readers (`data.message`) still show it. */
  message: string;
  /** Same as `error.code`; the old shape also had a top-level `code`. */
  code: string;
  /** Legacy top-level `field` (same as `error.field`). */
  field?: string;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

export function buildErrorBody(
  status: number,
  message: string,
  opts: { code?: string; field?: string; details?: unknown; extra?: Record<string, unknown> } = {},
): ApiErrorBody {
  const code = opts.code ?? defaultErrorCode(status);
  const error: ApiErrorBody["error"] = { code, message };
  if (opts.details !== undefined) error.details = opts.details;
  if (opts.field) error.field = opts.field;
  return {
    ...(opts.extra ?? {}),
    error,
    message,
    code,
    ...(opts.field ? { field: opts.field } : {}),
  };
}

/**
 * Turns any 4xx/5xx JSON body into the standard error shape, whatever the route wrote:
 *   `{ error: "text" }`, `{ error: "text", code, field, ... }`, `{ message: "text" }` or an already-standard body.
 * Extra keys the route added (for example `reason` or `numberChanged`) are kept.
 */
export function normalizeErrorBody(status: number, body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  const { error: rawError, message: rawMessage, code: rawCode, field: rawField, details: rawDetails, ...rest } = b;

  let message: string | undefined;
  let code: string | undefined = str(rawCode);
  let field: string | undefined = str(rawField);
  let details: unknown = rawDetails;
  const specificMessage = str(rawMessage);

  if (typeof rawError === "string") {
    message = str(rawError);
  } else if (rawError && typeof rawError === "object") {
    const e = rawError as Record<string, unknown>;
    message = str(e.message);
    code = str(e.code) ?? code;
    field = str(e.field) ?? field;
    if (e.details !== undefined) details = e.details;
  }
  // Only reshape bodies that really are errors: they carry `error` or `message`.
  if (!message && rawError === undefined && specificMessage === undefined) return body;
  message = message ?? specificMessage ?? "Request failed";
  const out = buildErrorBody(status, message, { code, field, details, extra: rest });
  // A route that sent both `error` and a more specific `message` keeps that message at the top level.
  out.message = specificMessage ?? message;
  return out;
}

/** Wraps `res.json` so every error response leaves the API in the standard shape. */
export function errorShape(_req: Request, res: Response, next: NextFunction): void {
  const originalJson = res.json.bind(res);
  res.json = ((body?: unknown) => {
    if (res.statusCode >= 400) return originalJson(normalizeErrorBody(res.statusCode, body));
    return originalJson(body);
  }) as Response["json"];
  next();
}

/** The node-postgres error behind an error (drizzle wraps it as `cause`). */
function pgErrorOf(err: any): { code: string; constraint?: string; table?: string; detail?: string; routine?: string } | null {
  for (let e = err, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) && (e.severity || e.routine || e.constraint !== undefined || e.schema !== undefined || e.table !== undefined || e.file)) {
      return e;
    }
  }
  return null;
}

/**
 * Database constraint errors are the caller's problem, not a server fault. Returns the client error to send
 * (status, message, code) or null for a Postgres error we do not translate. The SQL detail (table, column,
 * values) is logged by the caller and never put in the response.
 */
export function mapPgError(err: unknown): { status: number; message: string; code: string } | null {
  const pg = pgErrorOf(err);
  if (!pg) return null;
  switch (pg.code) {
    case "23001": // restrict_violation: ON DELETE RESTRICT on a row that is still referenced
      return { status: 409, message: "This record is still used by other records", code: "IN_USE" };
    case "23503": {
      // FK violation. "update or delete ... violates foreign key constraint ... on table X" = still referenced;
      // "insert or update on table X violates ..." = points at a row that does not exist.
      const referenced = /update or delete on table/i.test(String((err as any)?.message ?? "") + String((err as any)?.cause?.message ?? ""))
        || /is still referenced/i.test(String(pg.detail ?? ""));
      return referenced
        ? { status: 409, message: "This record is still used by other records", code: "IN_USE" }
        : { status: 400, message: "A referenced record does not exist", code: "INVALID_REFERENCE" };
    }
    case "23505":
      return { status: 409, message: "Already exists", code: "ALREADY_EXISTS" };
    case "23502":
      return { status: 400, message: "A required value is missing", code: "MISSING_VALUE" };
    case "23514":
      return { status: 400, message: "A value is not allowed", code: "CHECK_VIOLATION" };
    case "22P02":
    case "22007":
    case "22008":
    case "22003":
    case "22001":
      return { status: 400, message: "A value has an invalid format", code: "INVALID_VALUE" };
    default:
      return null;
  }
}

function zodMessage(err: ZodError): string {
  const first = err.issues[0];
  if (!first) return "Invalid request";
  const where = first.path.length ? `${first.path.join(".")}: ` : "";
  return `${where}${first.message}`;
}

export function errorHandler(
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  // A body that failed schema validation is the caller's mistake, not a server fault.
  if (err instanceof ZodError) {
    if (res.headersSent) return;
    const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message, code: i.code }));
    const first = err.issues[0];
    res.status(400).json(
      buildErrorBody(400, zodMessage(err), {
        code: "VALIDATION_ERROR",
        field: first?.path.length ? String(first.path[0]) : undefined,
        details,
      }),
    );
    return;
  }

  // Constraint violations from Postgres (FK, unique, check, bad input syntax) become client errors.
  const mapped = err.statusCode ? null : mapPgError(err);
  if (mapped) {
    const pg = pgErrorOf(err);
    logger.warn(
      { pgCode: pg?.code, constraint: pg?.constraint, table: pg?.table, method: req.method, url: req.url, userId: (req as any).userId },
      "Database constraint error mapped to client error",
    );
    if (res.headersSent) return;
    res.status(mapped.status).json(buildErrorBody(mapped.status, mapped.message, { code: mapped.code }));
    return;
  }

  // Library errors (body-parser, multer) carry a 4xx status/limit code rather than statusCode.
  const libStatus = (err as any).status;
  let status = err.statusCode ?? (typeof libStatus === "number" && libStatus >= 400 && libStatus < 600 ? libStatus : undefined);
  if (status === undefined) {
    const code = (err as any).code;
    status = typeof code === "string" && code.startsWith("LIMIT_") ? 413 : 500;
  }
  const userId = (req as any).userId;

  if (status >= 500) {
    logger.error(
      {
        err, // with its cause and stack; lib/logSafeError keeps query values out
        method: req.method,
        url: req.url,
        userId,
        statusCode: status,
      },
      "Unhandled error"
    );
  } else {
    logger.warn(
      {
        message: err.message,
        method: req.method,
        url: req.url,
        userId,
        statusCode: status,
      },
      "Client error"
    );
  }

  // Never leak internal error text (database messages, stack hints) for unexpected server errors.
  // Deliberate errors raised with createError() carry a statusCode and keep their message.
  const unexpected = status >= 500 && !err.statusCode;
  const publicMessage = unexpected ? "Internal server error" : err.message || "Request failed";
  const libCode = (err as any).type === "entity.parse.failed" ? "INVALID_JSON" : undefined;

  if (res.headersSent) return;
  res.status(status).json(
    buildErrorBody(status, publicMessage, {
      code: unexpected ? undefined : (typeof err.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(err.code) ? err.code : libCode),
      field: unexpected ? undefined : err.field,
      details: unexpected ? undefined : err.details,
    }),
  );
}
